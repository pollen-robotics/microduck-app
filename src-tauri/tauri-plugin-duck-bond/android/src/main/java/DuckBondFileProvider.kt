package com.pollenrobotics.duckbond

import androidx.core.content.FileProvider

/**
 * The provider a shared photo is read through. A subclass rather than `FileProvider` itself
 * because the manifest merger keys providers by class name: a second library declaring
 * `androidx.core.content.FileProvider` would collide with this one.
 */
class DuckBondFileProvider : FileProvider()
