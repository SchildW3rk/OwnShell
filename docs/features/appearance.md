# Appearance

Open **Settings → Appearance** to change the colors and size of the OwnShell desktop interface. Changes take effect immediately and persist on this device.

## Themes and color mode

Select one of eight themes: OwnShell, Nord, Solarized, Gruvbox, Catppuccin, Tokyo Night, Rosé Pine, or Everforest. Every theme has a light and a dark variant. **System** switches variants when macOS changes its appearance. **Light** or **Dark** keeps that variant selected.

The app theme also supplies the colors in code editors. Terminals use the current app theme by default. Choose a separate **Terminal theme** to apply another palette to local, SSH, native SSH, and Docker terminals. The separate terminal theme follows the same color mode.

## Create and share a custom theme

1. Select the theme you want to use as a starting point and choose **Duplicate**.
2. Enter a name, then edit app or terminal colors in the **Light** and **Dark** variants. Pick a color or type a six-digit hex value such as `#06b6d4`. The live preview shows the app controls, status messages, and all 16 ANSI colors. Expand any contrast warnings to see which text pairs fall below 4.5:1.
3. Choose **Save Changes**. You can reopen the editor or use **Reset colors to source** to restore both variants to the colors they had when duplicated or imported.

Use **Export JSON** to save the selected theme to a file. Use **Import JSON** to add and select a copy from an OwnShell theme file up to 32 KB. The imported theme receives its own identity, so your existing themes stay available. Select a custom theme and choose **Delete theme** to remove it.

## UI scale and fonts

Set **UI scale** between 90% and 125% in 5-point increments. Use the separate terminal and editor font settings to choose their font families and sizes.

## Open-source licenses

Open **Settings → Help & About → Open-source licenses** to search the license information for OwnShell, the theme palettes, and the direct libraries the desktop app ships with.
