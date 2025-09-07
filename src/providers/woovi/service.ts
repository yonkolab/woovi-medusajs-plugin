import { AbstractPaymentProvider, PaymentSessionStatus } from "@medusajs/framework/utils"
import {
    Logger,
    PaymentProviderError,
    PaymentProviderSessionResponse,
    ProviderWebhookPayload,
    WebhookActionResult,
    CreatePaymentProviderSession,
    UpdatePaymentProviderSession
} from "@medusajs/framework/types"
import { BigNumber } from "@medusajs/framework/utils"

import {
  WooviOptions,
  InjectedDependencies,
  PaymentProviderContext,
  CapturePaymentInput,
  CapturePaymentOutput,
  AuthorizePaymentInput,
  AuthorizePaymentOutput,
  CancelPaymentInput,
  CancelPaymentOutput,
  InitiatePaymentOutput,
  InitiatePaymentInput,
  DeletePaymentInput,
  DeletePaymentOutput,
  GetPaymentStatusOutput,
  GetPaymentStatusInput,
  RefundPaymentInput,
  RefundPaymentOutput,
  UpdatePaymentOutput,
  UpdatePaymentInput,
  RetrievePaymentInput,
} from "./types"
import { createClient } from "@woovi/node-sdk"

class WooviProviderService extends AbstractPaymentProvider<WooviOptions> {
  protected logger_: Logger
  protected options_: WooviOptions
  protected client
  protected baseUrl: string

  static identifier = "woovi"

  constructor(
    container: InjectedDependencies,
    options: WooviOptions
  ) {
    super(container, options)

    this.logger_ = container.logger
    this.options_ = options
    
    this.client = createClient({
      appId: options.appId,
      baseUrl: options.baseUrl,
      retries: options.retries || 3
    })
  }

  static validateOptions(options: Record<string, unknown>) {
    if (!options.appId) {
      throw new Error("appId is required in the provider's options.")
    }
    if (!options.baseUrl) {
      throw new Error("baseUrl is required in the provider's options.")
    }
  }

  async getWebhookActionAndData(
    payload: ProviderWebhookPayload["payload"]
  ): Promise<WebhookActionResult> {
    const {
      data,
      rawData,
      headers
    } = payload

    try {
      switch(data.event_type) {
        case "CHARGE_CREATED":
        case "CHARGE_COMPLETED":
        case "CHARGE_PAID":
          return {
            action: "authorized",
            data: {
              session_id: (data.metadata as Record<string, any>)?.session_id,
              amount: new BigNumber(data.value as number)
            }
          }
        case "CHARGE_EXPIRED":
        case "CHARGE_CANCELED":
          return {
            action: "failed",
            data: {
              session_id: (data.metadata as Record<string, any>)?.session_id,
              amount: new BigNumber(data.value as number)
            }
          }
        case "CHARGE_REFUNDED":
        case "REFUND_CREATED":
        case "REFUND_COMPLETED":
          return {
            action: "captured",
            data: {
              session_id: (data.metadata as Record<string, any>)?.session_id,
              amount: new BigNumber(data.value as number)
            }
          }
        default:
          return {
            action: "not_supported"
          }
      }
    } catch (e) {
      return {
        action: "failed",
        data: {
          session_id: (data.metadata as Record<string, any>)?.session_id,
          amount: new BigNumber(data.value as number)
        }
      }
    }
  }

  async initiatePayment(
    context: CreatePaymentProviderSession
  ): Promise<PaymentProviderError | PaymentProviderSessionResponse> {
    try {
      const { 
        amount,
        currency_code,
        context: paymentContext,
      } = context

      const cartId = (paymentContext as any)?.cart_id || ""
      const customer = (paymentContext as any)?.customer || {}

      const response = await this.client.charge.create({
        correlationID: cartId,
        value: amount,
        comment: `Payment for order ${cartId}`,
        customer: {
          name: `${customer.first_name || ""} ${customer.last_name || ""}`.trim(),
          taxID: customer.metadata?.taxId || "",
          email: customer.email || "",
          phone: customer.phone || ""
        }
      })

      return {
        data: {
          id: response.correlationID,
          qrcode: response.qrCodeInfo,
          status: response.status,
          ...response
        }
      }
    } catch (error) {
      return {
        error: error.message,
        code: error.code || "unknown_error"
      }
    }
  }

  async retrievePayment(
    input: RetrievePaymentInput
  ): Promise<PaymentProviderError | PaymentProviderSessionResponse["data"]> {
    try {
      const { id } = input.data
      const response = await this.client.charge.get({ id })
      
      return {
        data: {
          id: response.correlationID,
          status: response.status,
          ...response
        }
      }
    } catch (error) {
      return {
        error: error.message,
        code: error.code || "unknown_error"
      }
    }
  }

  async getPaymentStatus(
    paymentSessionData: Record<string, unknown>
  ): Promise<PaymentSessionStatus> {
    try {
      const { id } = paymentSessionData
      const response = await this.client.charge.get({ id: id as string })

      switch (response.status.toLowerCase()) {
        case "active":
        case "created":
          return PaymentSessionStatus.PENDING
        case "completed":
        case "paid":
          return PaymentSessionStatus.AUTHORIZED
        case "expired":
        case "canceled":
          return PaymentSessionStatus.CANCELED
        case "refunded":
          return PaymentSessionStatus.CAPTURED
        default:
          return PaymentSessionStatus.PENDING
      }
    } catch (error) {
      return PaymentSessionStatus.ERROR
    }
  }

  async cancelPayment(
    input: CancelPaymentInput
  ): Promise<CancelPaymentOutput> {
    try {
      const { id } = input.data
      const response = await this.client.charge.delete({ id })
      
      return {
        data: {
          id: response.correlationID,
          ...response
        }
      }
    } catch (error) {
      return {
        data: {
          id: input.data.id,
          error: error.message
        }
      }
    }
  }

  async refundPayment(
    input: RefundPaymentInput
  ): Promise<RefundPaymentOutput> {
    try {
      const { id, amount } = input.data
      const response = await this.client.refund.create({
        transactionEndToEndId: id,
        value: amount,
        correlationID: id,
        comment: `Refund for transaction ${id}`
      })
      
      return {
        data: {
          id: response.correlationID,
          ...response
        }
      }
    } catch (error) {
      return {
        data: {
          id: input.data.id,
          error: error.message
        }
      }
    }
  }

  async updatePayment(
    context: UpdatePaymentProviderSession
  ): Promise<PaymentProviderError | PaymentProviderSessionResponse> {
    try {
      const { 
        amount,
        context: paymentContext,
      } = context

      const cartId = (paymentContext as any)?.cart_id || ""
      const customer = (paymentContext as any)?.customer || {}

      // Como a Woovi não tem um endpoint específico para atualização,
      // vamos criar uma nova cobrança e cancelar a antiga
      const oldId = context.data?.id
      if (oldId) {
        await this.client.charge.delete({ id: oldId })
      }

      const response = await this.client.charge.create({
        correlationID: cartId,
        value: amount,
        comment: `Updated payment for order ${cartId}`,
        customer: {
          name: `${customer.first_name || ""} ${customer.last_name || ""}`.trim(),
          taxID: customer.metadata?.taxId || "",
          email: customer.email || "",
          phone: customer.phone || ""
        }
      })

      return {
        data: {
          id: response.correlationID,
          qrcode: response.qrCodeInfo,
          status: response.status,
          ...response
        }
      }
    } catch (error) {
      return {
        error: error.message,
        code: error.code || "unknown_error"
      }
    }
  }

  async capturePayment(
    input: CapturePaymentInput
  ): Promise<CapturePaymentOutput> {
    // A Woovi não tem um endpoint específico para captura
    // pois o pagamento é capturado automaticamente quando é feito
    return {
      data: {
        id: input.data.id
      }
    }
  }

  async authorizePayment(
    paymentSessionData: Record<string, unknown>
  ): Promise<PaymentProviderError | { status: PaymentSessionStatus; data: Record<string, unknown> }> {
    // A Woovi não tem um endpoint específico para autorização
    // pois o pagamento é autorizado automaticamente quando é feito
    return {
      status: PaymentSessionStatus.AUTHORIZED,
      data: paymentSessionData
    }
  }

  async deletePayment(
    input: DeletePaymentInput
  ): Promise<DeletePaymentOutput> {
    try {
      const { id } = input.data
      const response = await this.client.charge.delete({ id })
      
      return {
        data: {
          id: response.correlationID,
          ...response
        }
      }
    } catch (error) {
      return {
        data: {
          id: input.data.id,
          error: error.message
        }
      }
    }
  }
}

export default WooviProviderService