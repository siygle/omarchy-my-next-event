import QtQuick

// Safe plain-text element: never interprets untrusted calendar text as rich HTML.
Text {
  textFormat: Text.PlainText
  renderType: Text.NativeRendering
}
