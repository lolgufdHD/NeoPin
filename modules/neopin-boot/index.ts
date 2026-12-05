import { requireOptionalNativeModule } from "expo";

// See android/: brings the background location service back after a restart of the phone, and
// otherwise shows that sharing is paused. Android only.
type BootNativeModule = {
  dismissPausedNotice(): void;
};

// Null on iOS and in builds from before the module existed, which get this JavaScript through
// EAS Update too.
export const BootNative: BootNativeModule | null = requireOptionalNativeModule<BootNativeModule>("NeoPinBoot");
