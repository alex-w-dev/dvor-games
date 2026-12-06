type SdkHandlerOff = () => void;

type PlatformSDKInstance = {
  getPlayer(): Promise<{ id: string; username?: string }>;
  lobby: {
    join(): Promise<unknown>;
    leave(): Promise<void>;
    send(type: string, payload?: unknown): void;
    getState?(): unknown;
    onState(handler: (state: unknown) => void): SdkHandlerOff;
    onMessage(handler: (type: string, payload: unknown) => void): SdkHandlerOff;
    onMatchStarting(
      handler: (info: unknown) => void | boolean | Promise<void | boolean>,
    ): SdkHandlerOff;
  };
  match: {
    leave(): Promise<void>;
    send(type: string, payload?: unknown): void;
    onState(handler: (state: unknown) => void): SdkHandlerOff;
    onMessage(handler: (type: string, payload: unknown) => void): SdkHandlerOff;
    onEnded(handler: (reason: string) => void): SdkHandlerOff;
    getMatchData(): Record<string, unknown> | null;
  };
};

declare global {
  interface Window {
    PlatformSDK: {
      init(): Promise<PlatformSDKInstance>;
    };
  }
}

export {};
