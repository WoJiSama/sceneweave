export type UiTheme = 'light' | 'dark'

const uiThemeKey = 'sceneweave.v2.ui-theme'

export function readUiTheme(): UiTheme {
  try {
    return window.localStorage.getItem(uiThemeKey) === 'dark' ? 'dark' : 'light'
  } catch {
    return 'light'
  }
}

export function writeUiTheme(theme: UiTheme): void {
  try {
    window.localStorage.setItem(uiThemeKey, theme)
  } catch { /* Storage may be disabled. */ }
}

export function applyUiTheme(theme: UiTheme): void {
  document.documentElement.dataset.uiTheme = theme
  document.documentElement.style.colorScheme = theme
}
