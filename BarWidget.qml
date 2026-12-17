import QtQuick
import Quickshell.Io
import qs.Commons
import qs.Commons as Commons
import qs.Ui as Ui
import "IpcOwner.js" as IpcOwner
import "Model.js" as Model

// Bar widget for My Next Event.
// - Left click: toggle upcoming events / vendor / rules panel
// - Right click: execute the next event's preferred primary action
// - Middle click: sync calendars now
Ui.BarWidget {
  id: root
  moduleName: "io.github.siygle.my-next-event"

  // Preview properties for `omarchy agent look plugin --set ...`
  property bool demoMode: false
  property string previewText: ""
  property bool previewUrgent: false

  readonly property var panelItem: panelLoader.item
  readonly property var ctl: panelItem ? panelItem.eventsCtl : null
  readonly property bool opened: panelItem ? panelItem.opened === true : false
  readonly property bool popoutSwitchClosing: panelItem ? panelItem.popoutSwitchClosing === true : false
  readonly property var formatLocale: Qt.locale(Commons.I18n.formatLocale)

  Commons.Translations { id: strings; directory: Qt.resolvedUrl("i18n") }

  function open() { if (root.panelItem) root.panelItem.open() }
  function close() { if (root.panelItem) root.panelItem.close() }
  function toggle() { if (root.panelItem) root.panelItem.toggle() }
  function closeForPopoutSwitch() { if (root.panelItem) root.panelItem.closeForPopoutSwitch() }
  function refresh() { if (root.panelItem) root.panelItem.refresh() }
  function runPrimary() { if (root.panelItem) root.panelItem.runPrimaryNext() }

  function injectPanel() {
    var p = root.panelItem
    if (!p) return
    p.bar = root.bar
    if ("settings" in p) p.settings = root.settings
    p.anchorItem = button
    p.hostWidget = root
    if (root.demoMode && p.eventsCtl && !p.eventsCtl.demoMode) {
      p.eventsCtl.setDemoMode(true)
    }
  }

  onDemoModeChanged: injectPanel()
  onBarChanged: injectPanel()
  onSettingsChanged: injectPanel()

  implicitWidth: button.implicitWidth
  implicitHeight: button.implicitHeight
  readonly property real openPanelIndicatorWidth: button.labelWidth

  Loader {
    id: panelLoader
    active: true
    source: Qt.resolvedUrl("Panel.qml")
    visible: false
    onLoaded: { root.injectPanel(); Qt.callLater(root.injectPanel) }
  }

  property int ipcEpoch: 0
  readonly property bool ipcOwner: { root.ipcEpoch; return IpcOwner.isOwner(root) }
  function refreshIpc() { root.ipcEpoch++ }
  Component.onCompleted: { IpcOwner.watch(root.refreshIpc); IpcOwner.claim(root) }
  Component.onDestruction: IpcOwner.release(root)

  IpcHandler {
    target: "io.github.siygle.my-next-event"
    enabled: root.ipcOwner
    function open(): void { root.open() }
    function close(): void { root.close() }
    function toggle(): void { root.toggle() }
    function refresh(): void { root.refresh() }
    function runPrimary(): void { root.runPrimary() }
    function setDemo(enabled: string): void {
      if (root.ctl) root.ctl.setDemoMode(enabled === "true" || enabled === "1" || enabled === "on")
    }
    function showTab(name: string): void {
      if (root.panelItem) {
        root.panelItem.activeTab = name
        root.open()
      }
    }
  }

  function _t(k) { return strings.t(k) }
  function _fmtNum(v) { return Commons.I18n.formatNumber(v) }

  readonly property var nextEv: root.ctl ? root.ctl.nextEvent : null
  readonly property int nowSec: root.ctl ? root.ctl.nowSec : Math.floor(Date.now() / 1000)
  readonly property int maxTitleChars: (root.ctl && root.ctl.config && root.ctl.config.maxBarTitleChars)
    ? Number(root.ctl.config.maxBarTitleChars) : 24

  Ui.WidgetButton {
    id: button
    anchors.fill: parent
    bar: root.bar
    active: root.previewUrgent || (root.ctl ? root.ctl.nextUrgent : false)
    text: root.previewText !== ""
      ? Model.neutralizeText(root.previewText, 48)
      : Model.formatBarLabel(root.nextEv, root.nowSec, root.maxTitleChars, root.vertical, root._fmtNum, root._t)
    tooltipText: Model.formatTooltip(
      root.nextEv,
      root.nowSec,
      root.nextEv ? Model.formatTimeRange(root.nextEv, root.formatLocale, root._t) : "",
      root._t
    )
    onPressed: function(mouseButton) {
      if (mouseButton === Qt.RightButton) root.runPrimary()
      else if (mouseButton === Qt.MiddleButton) root.refresh()
      else root.toggle()
    }
  }
}
