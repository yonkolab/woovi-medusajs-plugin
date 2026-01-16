import {
	AbstractPaymentProvider,
	PaymentSessionStatus,
	BigNumber,
} from "@medusajs/framework/utils";
import {
	Logger,
	ProviderWebhookPayload,
	WebhookActionResult,
	InitiatePaymentInput,
	InitiatePaymentOutput,
	RetrievePaymentInput,
	RetrievePaymentOutput,
	GetPaymentStatusInput,
	GetPaymentStatusOutput,
	CancelPaymentInput,
	CancelPaymentOutput,
	RefundPaymentInput,
	RefundPaymentOutput,
	UpdatePaymentInput,
	UpdatePaymentOutput,
	CapturePaymentInput,
	CapturePaymentOutput,
	AuthorizePaymentInput,
	AuthorizePaymentOutput,
	DeletePaymentInput,
	DeletePaymentOutput,
} from "@medusajs/framework/types";
import crypto from "crypto";

import { WooviOptions, InjectedDependencies } from "./types";
import { createClient } from "@woovi/node-sdk";

// Tipos de resposta do SDK Woovi
type WooviChargeResponse = {
	correlationID?: string;
	qrCodeInfo?: unknown;
	brCode?: string;
	paymentLinkUrl?: string;
	status?: string;
	expiresDate?: string;
	transactionID?: string;
	pix?: {
		endToEndId?: string;
	};
	[key: string]: unknown;
};

class WooviProviderService extends AbstractPaymentProvider<WooviOptions> {
	protected logger_: Logger;
	protected options_: WooviOptions;
	protected client: ReturnType<typeof createClient>;

	static identifier = "woovi";

	constructor(container: InjectedDependencies, options: WooviOptions) {
		super(container, options);

		this.logger_ = container.logger;
		this.options_ = options;

		const baseUrl = options.sandbox
			? "https://api.woovi-sandbox.com/api/v1"
			: "https://api.openpix.com.br/api/v1";

		this.client = createClient({
			appId: options.appId,
			baseUrl,
			retries: options.retries || 3,
		});

		this.logger_.info(
			`Woovi: Provider initialized (sandbox: ${options.sandbox ?? false})`,
		);
	}

	static validateOptions(options: Record<string, unknown>) {
		if (!options.appId) {
			throw new Error("appId is required in the provider's options.");
		}
	}

	private validateWebhookSignature(
		payload: string,
		signature: string | undefined,
	): boolean {
		if (!this.options_.webhookSecret) {
			return true;
		}

		if (!signature) {
			this.logger_.warn("Woovi: Webhook received without signature");
			return false;
		}

		const expectedSignature = crypto
			.createHmac("sha1", this.options_.webhookSecret)
			.update(payload)
			.digest("base64");

		return signature === expectedSignature;
	}

	async getWebhookActionAndData(
		payload: ProviderWebhookPayload["payload"],
	): Promise<WebhookActionResult> {
		const { data, rawData, headers } = payload;

		try {
			// Validar assinatura HMAC-SHA1
			const signature = headers?.["x-openpix-signature"] as string | undefined;
			const rawPayload =
				typeof rawData === "string" ? rawData : JSON.stringify(rawData);

			if (!this.validateWebhookSignature(rawPayload, signature)) {
				this.logger_.error("Woovi: Invalid webhook signature");
				return { action: "not_supported" };
			}

			// Extrair tipo de evento - Woovi usa "event" no payload
			const eventType = (data as Record<string, unknown>).event as string;

			// Extrair dados do charge
			const charge = (data as Record<string, unknown>).charge as
				| Record<string, unknown>
				| undefined;
			const pix = (data as Record<string, unknown>).pix as
				| Record<string, unknown>
				| undefined;

			// Buscar session_id do additionalInfo
			let sessionId: string | undefined;
			const additionalInfo = charge?.additionalInfo as
				| Array<{ key: string; value: string }>
				| undefined;
			if (additionalInfo) {
				const sessionInfo = additionalInfo.find(
					(info) => info.key === "session_id",
				);
				sessionId = sessionInfo?.value;
			}

			// Fallback para correlationID se session_id não estiver no additionalInfo
			if (!sessionId) {
				sessionId = charge?.correlationID as string;
			}

			const value = (charge?.value || pix?.value || 0) as number;

			this.logger_.info(
				`Woovi: Webhook received - event: ${eventType}, session_id: ${sessionId}`,
			);

			switch (eventType) {
				case "OPENPIX:CHARGE_CREATED":
					// Cobrança criada, aguardando pagamento
					return { action: "not_supported" };

				case "OPENPIX:CHARGE_COMPLETED":
					// Pagamento confirmado
					this.logger_.info(
						`Woovi: Payment completed for session ${sessionId}`,
					);
					return {
						action: "authorized",
						data: {
							session_id: sessionId,
							amount: new BigNumber(value),
						},
					};

				case "OPENPIX:CHARGE_EXPIRED":
					this.logger_.info(`Woovi: Charge expired for session ${sessionId}`);
					return {
						action: "failed",
						data: {
							session_id: sessionId,
							amount: new BigNumber(value),
						},
					};

				case "OPENPIX:TRANSACTION_RECEIVED":
					// Transação Pix recebida (pode ser usada como alternativa ao CHARGE_COMPLETED)
					this.logger_.info(
						`Woovi: Transaction received for session ${sessionId}`,
					);
					return {
						action: "authorized",
						data: {
							session_id: sessionId,
							amount: new BigNumber(value),
						},
					};

				case "OPENPIX:TRANSACTION_REFUND_RECEIVED":
					this.logger_.info(`Woovi: Refund received for session ${sessionId}`);
					return {
						action: "captured",
						data: {
							session_id: sessionId,
							amount: new BigNumber(value),
						},
					};

				default:
					this.logger_.debug(`Woovi: Unhandled webhook event: ${eventType}`);
					return { action: "not_supported" };
			}
		} catch (e) {
			this.logger_.error(
				`Woovi: Error processing webhook - ${(e as Error).message}`,
			);
			return {
				action: "failed",
				data: {
					session_id: (
						(data as Record<string, unknown>).charge as Record<string, unknown>
					)?.correlationID as string,
					amount: new BigNumber(0),
				},
			};
		}
	}

	async initiatePayment(
		input: InitiatePaymentInput,
	): Promise<InitiatePaymentOutput> {
		const { amount, currency_code, context: paymentContext } = input;

		const cartId =
			((paymentContext as Record<string, unknown>)?.cart_id as string) || "";
		const sessionId =
			((paymentContext as Record<string, unknown>)?.session_id as string) || "";
		const customer =
			((paymentContext as Record<string, unknown>)?.customer as Record<
				string,
				unknown
			>) || {};

		this.logger_.info(
			`Woovi: Initiating payment for cart ${cartId}, session ${sessionId}`,
		);

		try {
			// Usar correlationID único para evitar duplicatas
			const correlationID = `${cartId}-${Date.now()}`;

			const rawResponse = await this.client.charge.create({
				correlationID,
				value: Number(amount),
				comment: `Payment for order ${cartId}`,
				additionalInfo: [
					{ key: "session_id", value: sessionId },
					{ key: "cart_id", value: cartId },
					{ key: "currency", value: currency_code },
				],
				customer: {
					name:
						`${(customer.first_name as string) || ""} ${(customer.last_name as string) || ""}`.trim() ||
						"Customer",
					taxID:
						((customer.metadata as Record<string, unknown>)?.taxId as string) ||
						"",
					email: (customer.email as string) || "",
					phone: (customer.phone as string) || "",
				},
			});

			const response = rawResponse as unknown as WooviChargeResponse;

			this.logger_.info(
				`Woovi: Payment initiated successfully - correlationID: ${response.correlationID}`,
			);

			return {
				id: response.correlationID || correlationID,
				status: PaymentSessionStatus.PENDING,
				data: {
					qrcode: response.qrCodeInfo,
					brCode: response.brCode,
					paymentLinkUrl: response.paymentLinkUrl,
					expiresAt: response.expiresDate,
					...response,
				},
			};
		} catch (error) {
			this.logger_.error(
				`Woovi: Failed to initiate payment - ${(error as Error).message}`,
			);
			throw error;
		}
	}

	async retrievePayment(
		input: RetrievePaymentInput,
	): Promise<RetrievePaymentOutput> {
		const { data } = input;
		const id = data?.id as string;

		this.logger_.debug(`Woovi: Retrieving payment ${id}`);

		try {
			const rawResponse = await this.client.charge.get({ id });
			const response = rawResponse as unknown as WooviChargeResponse;

			return {
				data: {
					id: response.correlationID,
					status: response.status,
					qrcode: response.qrCodeInfo,
					brCode: response.brCode,
					...response,
				},
			};
		} catch (error) {
			this.logger_.error(
				`Woovi: Failed to retrieve payment - ${(error as Error).message}`,
			);
			throw error;
		}
	}

	async getPaymentStatus(
		input: GetPaymentStatusInput,
	): Promise<GetPaymentStatusOutput> {
		const { data } = input;
		const id = data?.id as string;

		this.logger_.debug(`Woovi: Getting payment status for ${id}`);

		try {
			const rawResponse = await this.client.charge.get({ id });
			const response = rawResponse as unknown as WooviChargeResponse;
			const status = ((response.status as string) || "").toLowerCase();

			let paymentStatus: PaymentSessionStatus;

			switch (status) {
				case "active":
				case "created":
					paymentStatus = PaymentSessionStatus.PENDING;
					break;
				case "completed":
				case "paid":
					paymentStatus = PaymentSessionStatus.AUTHORIZED;
					break;
				case "expired":
				case "canceled":
					paymentStatus = PaymentSessionStatus.CANCELED;
					break;
				default:
					this.logger_.warn(`Woovi: Unknown payment status: ${status}`);
					paymentStatus = PaymentSessionStatus.PENDING;
			}

			return { status: paymentStatus };
		} catch (error) {
			this.logger_.error(
				`Woovi: Failed to get payment status - ${(error as Error).message}`,
			);
			return { status: PaymentSessionStatus.ERROR };
		}
	}

	async cancelPayment(input: CancelPaymentInput): Promise<CancelPaymentOutput> {
		const { data } = input;
		const id = data?.id as string;

		this.logger_.info(`Woovi: Canceling payment ${id}`);

		try {
			const rawResponse = await this.client.charge.delete({ id });
			const response = rawResponse as unknown as WooviChargeResponse;

			this.logger_.info(`Woovi: Payment canceled successfully - ${id}`);
			return {
				data: {
					id: response.correlationID || id,
					...response,
				},
			};
		} catch (error) {
			this.logger_.error(
				`Woovi: Failed to cancel payment - ${(error as Error).message}`,
			);
			throw error;
		}
	}

	async refundPayment(input: RefundPaymentInput): Promise<RefundPaymentOutput> {
		const { data, amount } = input;
		const id = data?.id as string;
		const refundAmount = Number(amount);

		this.logger_.info(
			`Woovi: Initiating refund for ${id}, amount: ${refundAmount}`,
		);

		try {
			// Primeiro, buscar a cobrança para obter o endToEndId da transação PIX
			const rawCharge = await this.client.charge.get({ id });
			const charge = rawCharge as unknown as WooviChargeResponse;

			// O endToEndId vem da transação PIX, não do charge
			const endToEndId = charge.transactionID || charge.pix?.endToEndId;

			if (!endToEndId) {
				this.logger_.error(
					`Woovi: Cannot refund - no transaction ID found for charge ${id}`,
				);
				throw new Error(
					"No transaction ID found. Payment may not have been completed.",
				);
			}

			const rawResponse = await this.client.refund.create({
				transactionEndToEndId: endToEndId,
				value: refundAmount,
				correlationID: `refund-${id}-${Date.now()}`,
				comment: `Refund for transaction ${id}`,
			});
			const response = rawResponse as unknown as WooviChargeResponse;

			this.logger_.info(
				`Woovi: Refund initiated successfully - refundId: ${response.correlationID}`,
			);
			return {
				data: {
					id: response.correlationID || id,
					...response,
				},
			};
		} catch (error) {
			this.logger_.error(
				`Woovi: Failed to create refund - ${(error as Error).message}`,
			);
			throw error;
		}
	}

	async updatePayment(input: UpdatePaymentInput): Promise<UpdatePaymentOutput> {
		const { amount, context: paymentContext, data: existingData } = input;

		const cartId =
			((paymentContext as Record<string, unknown>)?.cart_id as string) || "";
		const sessionId =
			((paymentContext as Record<string, unknown>)?.session_id as string) || "";
		const customer =
			((paymentContext as Record<string, unknown>)?.customer as Record<
				string,
				unknown
			>) || {};

		this.logger_.info(`Woovi: Updating payment for cart ${cartId}`);

		try {
			// Woovi não suporta atualização direta - cancelar e criar nova cobrança
			const oldId = existingData?.id as string;
			if (oldId) {
				try {
					await this.client.charge.delete({ id: oldId });
					this.logger_.debug(`Woovi: Old charge ${oldId} deleted`);
				} catch (deleteError) {
					this.logger_.warn(
						`Woovi: Could not delete old charge ${oldId} - ${(deleteError as Error).message}`,
					);
				}
			}

			const correlationID = `${cartId}-${Date.now()}`;

			const rawResponse = await this.client.charge.create({
				correlationID,
				value: Number(amount),
				comment: `Updated payment for order ${cartId}`,
				additionalInfo: [
					{ key: "session_id", value: sessionId },
					{ key: "cart_id", value: cartId },
				],
				customer: {
					name:
						`${(customer.first_name as string) || ""} ${(customer.last_name as string) || ""}`.trim() ||
						"Customer",
					taxID:
						((customer.metadata as Record<string, unknown>)?.taxId as string) ||
						"",
					email: (customer.email as string) || "",
					phone: (customer.phone as string) || "",
				},
			});

			const response = rawResponse as unknown as WooviChargeResponse;

			this.logger_.info(
				`Woovi: Payment updated successfully - correlationID: ${response.correlationID}`,
			);

			return {
				status: PaymentSessionStatus.PENDING,
				data: {
					id: response.correlationID,
					qrcode: response.qrCodeInfo,
					brCode: response.brCode,
					paymentLinkUrl: response.paymentLinkUrl,
					...response,
				},
			};
		} catch (error) {
			this.logger_.error(
				`Woovi: Failed to update payment - ${(error as Error).message}`,
			);
			throw error;
		}
	}

	async capturePayment(
		input: CapturePaymentInput,
	): Promise<CapturePaymentOutput> {
		const { data } = input;
		const id = data?.id as string;

		// Woovi/Pix captura automaticamente quando o pagamento é feito
		// Não há ação necessária aqui
		this.logger_.debug(
			`Woovi: Capture requested for ${id} (auto-captured by Pix)`,
		);
		return {
			data: {
				id,
			},
		};
	}

	async authorizePayment(
		input: AuthorizePaymentInput,
	): Promise<AuthorizePaymentOutput> {
		const { data } = input;

		// Woovi/Pix autoriza automaticamente quando o pagamento é confirmado via webhook
		this.logger_.debug(
			`Woovi: Authorize requested for ${data?.id} (auto-authorized by Pix)`,
		);
		return {
			status: PaymentSessionStatus.AUTHORIZED,
			data: data || {},
		};
	}

	async deletePayment(input: DeletePaymentInput): Promise<DeletePaymentOutput> {
		const { data } = input;
		const id = data?.id as string;

		this.logger_.info(`Woovi: Deleting payment ${id}`);

		try {
			const rawResponse = await this.client.charge.delete({ id });
			const response = rawResponse as unknown as WooviChargeResponse;

			this.logger_.info(`Woovi: Payment deleted successfully - ${id}`);
			return {
				data: {
					id: response.correlationID || id,
					...response,
				},
			};
		} catch (error) {
			this.logger_.error(
				`Woovi: Failed to delete payment - ${(error as Error).message}`,
			);
			throw error;
		}
	}
}

export default WooviProviderService;
