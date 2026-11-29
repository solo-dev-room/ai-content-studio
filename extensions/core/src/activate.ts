import { smokeStatus } from "@ai-content-studio/extension-api";
import type { CoreSmokeApi } from "@ai-content-studio/extension-api";

export function activate(): CoreSmokeApi {
  return { ping: () => smokeStatus };
}
