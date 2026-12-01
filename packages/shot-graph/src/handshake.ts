import { type UseHostRootOptions } from "@gaggiuino/ui";

/**
 * What the shot graph sends the host in `ui/initialize`: its name, and the
 * capabilities it provides. `main.tsx` passes it to `useHostRoot`.
 *
 * It is a module of its own so that `handshake.test.ts` can check it. No test
 * renders `main.tsx`.
 *
 * `availableDisplayModes` lists both modes `useDisplayMode` can ask for. The
 * spec lets a host decline a mode the app did not declare, and then the
 * fullscreen button would do nothing.
 */
export const HANDSHAKE: Required<
  Pick<UseHostRootOptions<unknown>, "appInfo" | "capabilities">
> = {
  appInfo: { name: "Shot Graph", version: "1.0.0" },
  capabilities: { availableDisplayModes: ["inline", "fullscreen"] },
};
