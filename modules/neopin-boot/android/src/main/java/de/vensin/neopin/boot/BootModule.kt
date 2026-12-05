package de.vensin.neopin.boot

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class BootModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NeoPinBoot")

    // The app runs the location service again, the notice that it had stopped can go.
    Function("dismissPausedNotice") {
      appContext.reactContext?.let { PausedNotice.dismiss(it) }
    }
  }
}
