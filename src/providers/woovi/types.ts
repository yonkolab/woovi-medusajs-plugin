import { Logger } from "@medusajs/framework/types";

export type WooviOptions = {
	appId: string;
	sandbox?: boolean;
	webhookSecret?: string;
	retries?: number;
};

export type InjectedDependencies = {
	logger: Logger;
};
