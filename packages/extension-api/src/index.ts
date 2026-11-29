export const coreExtensionId = "solo-dev-room.ai-content-studio-core";
export const smokeStatus = "ready";

export interface CoreSmokeApi {
  ping(): typeof smokeStatus;
}
