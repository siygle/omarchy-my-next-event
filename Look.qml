import QtQuick
import qs.Commons as Commons
import "Model.js" as Model

// Theme tokens synced live with the active Omarchy theme and font scale.
QtObject {
  id: look

  readonly property color fg: Model.colorOr(Commons.Color.foreground, "#c0caf5")
  readonly property color accent: Model.colorOr(Commons.Color.accent, "#7aa2f7")
  readonly property color urgent: Model.colorOr(Commons.Color.urgent, "#f7768e")
  readonly property color bg: Model.colorOr(Commons.Color.background, "#1a1b26")
  readonly property string family: Commons.Style && Commons.Style.font && Commons.Style.font.family
    ? String(Commons.Style.font.family) : ""
  readonly property real radius: Model.numOr(Commons.Style ? Commons.Style.cornerRadius : undefined, 0)

  readonly property var sizes: ({ caption: 10, bodySmall: 11, body: 12, subtitle: 13, title: 14, heading: 16 })
  function fs(token, fallback) {
    var v = Commons.Style && Commons.Style.font ? Commons.Style.font[token] : undefined
    return Model.numOr(v, fallback !== undefined ? fallback : (sizes[token] || 12))
  }
  function sp(n) {
    return Commons.Style && typeof Commons.Style.space === "function"
      ? Model.numOr(Commons.Style.space(n), n)
      : n
  }
  function a(c, alpha) { return Qt.rgba(c.r, c.g, c.b, alpha) }

  readonly property color dim: a(fg, 0.62)
  readonly property color subtle: a(fg, 0.45)
  readonly property color cardFill: a(fg, 0.05)
  readonly property color hoverFill: a(fg, 0.09)
  readonly property color selectedFill: a(accent, 0.16)
  readonly property color urgentFill: a(urgent, 0.16)
  readonly property color line: a(fg, 0.12)
  readonly property color border: a(fg, 0.24)
}
