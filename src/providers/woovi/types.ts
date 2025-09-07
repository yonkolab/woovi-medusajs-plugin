import { Logger } from "@medusajs/framework/types"

export type WooviOptions = {
  apiKey: string,
  appId: string,
  baseUrl: string,
  retries?: number
}

export type PaymentProviderContext = {
  cart_id?: string
  customer?: {
    first_name?: string
    last_name?: string
    email?: string
    phone?: string
    metadata?: {
      taxId?: string
    }
  }
}

export type CapturePaymentInput = {
  data: {
    id: string
  }
}

export type CapturePaymentOutput = {
  data: {
    id: string
  }
}

export type AuthorizePaymentInput = {
  data: {
    id: string
  }
}

export type AuthorizePaymentOutput = {
  data: {
    id: string
  }
}

export type CancelPaymentInput = {
  data: {
    id: string
  }
}

export type CancelPaymentOutput = {
  data: {
    id: string
    error?: string
  }
}

export type InitiatePaymentInput = {
  data: {
    id: string
  }
}

export type InitiatePaymentOutput = {
  data: {
    id: string
  }
}

export type DeletePaymentInput = {
  data: {
    id: string
  }
}

export type DeletePaymentOutput = {
  data: {
    id: string
    error?: string
  }
}

export type GetPaymentStatusInput = {
  data: {
    id: string
  }
}

export type GetPaymentStatusOutput = {
  data: {
    id: string
  }
}

export type UpdatePaymentInput = {
  data: {
    id: string
  }
}

export type UpdatePaymentOutput = {
  data: {
    id: string
  }
}

export type RetrievePaymentInput = {
  data: {
    id: string
  }
}

export type RetrievePaymentOutput = {
  data: {
    id: string
    error?: string
  }
}

export type RefundPaymentInput = {
  data: {
    id: string
    amount: number
  }
}

export type RefundPaymentOutput = {
  data: {
    id: string
    error?: string
  }
}

export type InjectedDependencies = {
  logger: Logger
}


