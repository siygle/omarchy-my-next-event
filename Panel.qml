import QtQuick
import qs.Commons
import qs.Commons as Commons
import qs.Ui as Ui
import "Model.js" as Model

// Keyboard-driven Omarchy panel for My Next Event.
// Generous typography & spacious layout with single focused schedule canvas
// and drill-down views for Calendars & Preferences and Actions & Rules.
Ui.Panel {
  id: root

  moduleName: "io.github.siygle.my-next-event"
  manageIpc: false

  property var anchorItem: null
  property var hostWidget: null
  property alias eventsCtl: ctl
  property string activeTab: "upcoming"  // "upcoming" | "calendars" | "actions"
  property string selectedEventId: ""

  readonly property var formatLocale: Qt.locale(Commons.I18n.formatLocale)
  readonly property bool isEditing: (calTab && calTab.editing) || (actTab && actTab.editing)
  readonly property string todayHeading: {
    var d = new Date(ctl.nowMs)
    return d.toLocaleDateString(root.formatLocale, "ddd d MMM").toUpperCase()
  }

  Look { id: look }
  Commons.Translations { id: strings; directory: Qt.resolvedUrl("i18n") }

  EventController {
    id: ctl
  }

  function open() {
    root.controller.show()
    ctl.nowMs = Date.now()
    if (!ctl.syncing && !ctl.demoMode && ctl.hasEnabledSources) ctl.loadStatus()
  }

  function close() {
    root.activeTab = "upcoming"
    root.controller.hide()
  }

  function toggle() {
    if (root.opened) root.close()
    else root.open()
  }

  function refresh() {
    ctl.sync(ctl.demoMode)
  }

  function runPrimaryNext() {
    return ctl.runPrimaryNext()
  }

  function moveSelection(dy) {
    if (root.activeTab !== "upcoming") return
    var list = []
    var evs = ctl.events || []
    for (var i = 0; i < evs.length; i++) {
      if (Number(evs[i].endEpoch) > ctl.nowSec) list.push(evs[i])
    }
    if (list.length === 0) return
    var idx = -1
    for (var j = 0; j < list.length; j++) {
      if (list[j].id === root.selectedEventId) { idx = j; break }
    }
    if (idx < 0) root.selectedEventId = list[0].id
    else {
      var nextIdx = Math.max(0, Math.min(list.length - 1, idx + dy))
      root.selectedEventId = list[nextIdx].id
    }
  }

  function triggerSelectedOrNext() {
    var evs = ctl.events || []
    for (var i = 0; i < evs.length; i++) {
      if (evs[i].id === root.selectedEventId && evs[i].primaryAction) {
        ctl.runAction(evs[i], evs[i].primaryAction)
        return
      }
    }
    ctl.runPrimaryNext()
  }

  onOpenedChanged: if (root.opened) { focusRetry.count = 0; focusRetry.restart() }

  Timer {
    id: focusRetry
    property int count: 0
    interval: 150
    repeat: true
    onTriggered: {
      if (!root.opened || focusRetry.count >= 5) { focusRetry.stop(); return }
      focusRetry.count++
      if (root.isEditing) return
      if (!keyCatcher.activeFocus) keyCatcher.forceActiveFocus()
    }
  }

  Ui.KeyboardPanel {
    id: panel
    anchorItem: root.anchorItem
    owner: root.hostWidget || root
    bar: root.bar
    open: root.opened
    yielding: ctl.authInProgress
    focusTarget: keyCatcher
    padding: Style.space(22)
    contentWidth: panel.fittedContentWidth(Style.space(560))
    contentHeight: panel.fittedContentHeight(content.implicitHeight)

    Ui.PanelKeyCatcher {
      id: keyCatcher
      anchors.fill: parent
      blocked: root.isEditing
      onCloseRequested: {
        if (root.activeTab !== "upcoming") root.activeTab = "upcoming"
        else root.close()
      }
      onTabRequested: function(direction) {
        if (root.bar && typeof root.bar.switchPanelFrom === "function") {
          root.bar.switchPanelFrom(root.hostWidget || root, direction)
        }
      }
      onMoveRequested: function(dx, dy) { if (dy !== 0) root.moveSelection(dy) }
      onActivateRequested: if (root.activeTab === "upcoming") root.triggerSelectedOrNext()
      onTextKey: function(text) {
        if (text === "r" || text === "R") root.refresh()
        else if (text === "1") root.activeTab = "upcoming"
        else if (text === "2") root.activeTab = "calendars"
        else if (text === "3") root.activeTab = "actions"
      }
    }

    Column {
      id: content
      width: parent.width
      spacing: Style.space(16)

      // ---- Minimal Top Header
      Item {
        width: parent.width
        height: Style.space(34)

        // Schedule view header: date + subtle live status
        Row {
          visible: root.activeTab === "upcoming"
          anchors.left: parent.left
          anchors.verticalCenter: parent.verticalCenter
          spacing: Style.space(10)

          PlainText {
            text: root.todayHeading
            color: look.dim
            font.family: look.family
            font.pixelSize: Style.space(13)
            font.bold: true
            font.letterSpacing: 1.2
            anchors.verticalCenter: parent.verticalCenter
          }

          PlainText {
            visible: text !== ""
            text: {
              if (ctl.authInProgress) return "· " + strings.t("status.waitingAuth")
              if (ctl.syncing) return "· " + strings.t("status.syncing")
              if (ctl.statusBanner !== "") return "· " + ctl.statusBanner
              if (ctl.demoMode) return "· " + strings.t("status.demoTag")
              return ""
            }
            color: look.accent
            font.family: look.family
            font.pixelSize: Style.space(13)
            font.bold: true
            anchors.verticalCenter: parent.verticalCenter
          }
        }

        // Sub-view header: back arrow + view title
        Row {
          visible: root.activeTab !== "upcoming"
          anchors.left: parent.left
          anchors.verticalCenter: parent.verticalCenter
          spacing: Style.space(8)

          Ui.PanelActionButton {
            iconText: Commons.I18n.rightToLeft ? Model.ICONS.arrowRight : Model.ICONS.arrowLeft
            tooltipText: strings.t("common.back")
            fontSize: Style.space(17)
            size: Style.space(32)
            anchors.verticalCenter: parent.verticalCenter
            onClicked: root.activeTab = "upcoming"
          }

          PlainText {
            text: root.activeTab === "calendars" ? strings.t("tabs.calendars") : strings.t("tabs.actions")
            color: look.fg
            font.family: look.family
            font.pixelSize: Style.space(18)
            font.bold: true
            anchors.verticalCenter: parent.verticalCenter
          }
        }

        // Right header actions on Schedule view
        Row {
          visible: root.activeTab === "upcoming"
          anchors.right: parent.right
          anchors.verticalCenter: parent.verticalCenter
          spacing: Style.space(4)

          Ui.PanelActionButton {
            iconText: Model.ICONS.refresh
            tooltipText: strings.t("header.syncNow")
            fontSize: Style.space(17)
            size: Style.space(32)
            onClicked: root.refresh()
          }

          Ui.PanelActionButton {
            iconText: Model.ICONS.bolt
            tooltipText: strings.t("tabs.actions")
            fontSize: Style.space(17)
            size: Style.space(32)
            onClicked: root.activeTab = "actions"
          }

          Ui.PanelActionButton {
            iconText: Model.ICONS.cog
            tooltipText: strings.t("tabs.calendars")
            fontSize: Style.space(17)
            size: Style.space(32)
            onClicked: root.activeTab = "calendars"
          }
        }

        // Right header action on sub-views (+ Add / Cancel)
        Ui.Button {
          visible: root.activeTab === "calendars"
          anchors.right: parent.right
          anchors.verticalCenter: parent.verticalCenter
          bordered: true
          selected: !calTab.addFormOpen
          iconText: calTab.addFormOpen ? Model.ICONS.close : Model.ICONS.plus
          text: calTab.addFormOpen ? strings.t("common.cancel") : strings.t("calendars.add")
          fontSize: Style.space(13)
          iconSize: Style.space(14)
          horizontalPadding: Style.space(12)
          verticalPadding: Style.space(5)
          onClicked: calTab.toggleAddForm()
        }

        Ui.Button {
          visible: root.activeTab === "actions"
          anchors.right: parent.right
          anchors.verticalCenter: parent.verticalCenter
          bordered: true
          selected: !actTab.addRuleOpen
          iconText: actTab.addRuleOpen ? Model.ICONS.close : Model.ICONS.plus
          text: actTab.addRuleOpen ? strings.t("common.cancel") : strings.t("actions.addRule")
          fontSize: Style.space(13)
          iconSize: Style.space(14)
          horizontalPadding: Style.space(12)
          verticalPadding: Style.space(5)
          onClicked: actTab.toggleAddForm()
        }
      }

      // ---- Minimal Error Notice
      Item {
        visible: ctl.lastError !== ""
        width: parent.width
        height: visible ? Math.max(errTxt.implicitHeight, errClose.implicitHeight) + Style.space(8) : 0

        Rectangle {
          anchors.left: parent.left
          anchors.top: parent.top
          anchors.bottom: parent.bottom
          width: Style.space(3)
          color: look.urgent
        }

        PlainText {
          id: errTxt
          anchors.left: parent.left
          anchors.leftMargin: Style.space(12)
          anchors.right: errClose.left
          anchors.rightMargin: Style.space(8)
          anchors.verticalCenter: parent.verticalCenter
          text: ctl.lastError
          color: look.urgent
          font.family: look.family
          font.pixelSize: Style.space(13)
          wrapMode: Text.WordWrap
        }

        Ui.PanelActionButton {
          id: errClose
          anchors.right: parent.right
          anchors.verticalCenter: parent.verticalCenter
          iconText: Model.ICONS.close
          fontSize: Style.space(15)
          size: Style.space(28)
          onClicked: ctl.lastError = ""
        }
      }

      // ---- Active View Body
      UpcomingTab {
        visible: root.activeTab === "upcoming"
        width: parent.width
        look: look
        ctl: ctl
        strings: strings
        formatLocale: root.formatLocale
        selectedEventId: root.selectedEventId
        onSelectEvent: function(id) { root.selectedEventId = id }
        onOpenCalendars: root.activeTab = "calendars"
        onOpenActions: root.activeTab = "actions"
      }

      CalendarsTab {
        id: calTab
        visible: root.activeTab === "calendars"
        width: parent.width
        look: look
        ctl: ctl
        strings: strings
      }

      ActionsTab {
        id: actTab
        visible: root.activeTab === "actions"
        width: parent.width
        look: look
        ctl: ctl
        strings: strings
      }
    }
  }
}
