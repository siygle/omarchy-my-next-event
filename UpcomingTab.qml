import QtQuick
import qs.Commons
import qs.Commons as Commons
import qs.Ui as Ui
import "Model.js" as Model

// Main Schedule view: oversized typographic Hero over a spacious editorial timeline.
Column {
  id: root

  required property QtObject look
  required property QtObject ctl
  required property QtObject strings
  required property var formatLocale
  property string selectedEventId: ""

  signal selectEvent(string eventId)
  signal openCalendars()
  signal openActions()

  spacing: Style.space(18)

  readonly property var nextEv: ctl.nextEvent
  readonly property var groups: Model.groupEventsByDay(ctl.events, ctl.nowMs, root.formatLocale, root.t)
  readonly property color heroAccent: ctl.nextUrgent ? look.urgent : look.accent
  readonly property real liveProgress: Model.eventProgress(root.nextEv, ctl.nowSec)

  function fmtNum(v) { return Commons.I18n.formatNumber(v) }
  function t(k) { return strings.t(k) }

  // ---- Empty / Onboarding state
  Column {
    visible: !root.nextEv && root.groups.length === 0
    width: parent.width
    topPadding: Style.space(24)
    bottomPadding: Style.space(20)
    spacing: Style.space(12)

    PlainText {
      anchors.horizontalCenter: parent.horizontalCenter
      text: Model.ICONS.calendarClock
      color: look.dim
      font.family: look.family
      font.pixelSize: Style.space(44)
    }

    PlainText {
      width: parent.width
      horizontalAlignment: Text.AlignHCenter
      wrapMode: Text.WordWrap
      text: ctl.hasEnabledSources ? strings.t("empty.clearSchedule") : strings.t("empty.noCalendars")
      color: look.fg
      font.family: look.family
      font.pixelSize: Style.space(18)
      font.bold: true
    }

    PlainText {
      width: Math.min(parent.width - Style.space(24), Style.space(400))
      anchors.horizontalCenter: parent.horizontalCenter
      horizontalAlignment: Text.AlignHCenter
      wrapMode: Text.WordWrap
      text: ctl.hasEnabledSources ? strings.t("empty.clearHint") : strings.t("empty.setupHint")
      color: look.dim
      font.family: look.family
      font.pixelSize: Style.space(14)
    }

    Row {
      anchors.horizontalCenter: parent.horizontalCenter
      topPadding: Style.space(8)
      spacing: Style.space(10)

      Ui.Button {
        selected: true
        bordered: true
        iconText: Model.ICONS.plus
        text: strings.t("empty.addCalendar")
        fontSize: Style.space(14)
        iconSize: Style.space(15)
        horizontalPadding: Style.space(16)
        verticalPadding: Style.space(8)
        onClicked: root.openCalendars()
      }

      Ui.Button {
        bordered: true
        iconText: Model.ICONS.play
        text: strings.t("empty.tryDemo")
        fontSize: Style.space(14)
        iconSize: Style.space(15)
        horizontalPadding: Style.space(16)
        verticalPadding: Style.space(8)
        onClicked: ctl.setDemoMode(true)
      }
    }
  }

  // ---- Typographic Hero for the Next / Live Event
  Column {
    visible: root.nextEv !== null
    width: parent.width
    spacing: Style.space(16)

    Item {
      width: parent.width
      height: Math.max(metricCol.implicitHeight, detailsCol.implicitHeight)

      // Left oversized countdown readout
      Column {
        id: metricCol
        anchors.left: parent.left
        anchors.verticalCenter: parent.verticalCenter
        width: Style.space(114)
        spacing: Style.space(3)

        Row {
          spacing: Style.space(6)

          Rectangle {
            visible: ctl.nextLive
            width: Style.space(7)
            height: width
            radius: width / 2
            color: root.heroAccent
            anchors.verticalCenter: parent.verticalCenter

            SequentialAnimation on opacity {
              running: ctl.nextLive
              loops: Animation.Infinite
              NumberAnimation { to: 0.3; duration: Style.duration(850); easing.type: Easing.OutCubic }
              NumberAnimation { to: 1.0; duration: Style.duration(850); easing.type: Easing.OutCubic }
            }
          }

          PlainText {
            text: {
              if (!root.nextEv) return ""
              if (root.nextEv.allDay) return strings.t("hero.kickerAllDay").toUpperCase()
              if (ctl.nextLive) return strings.t("hero.kickerLive").toUpperCase()
              return strings.t("hero.kickerNext").toUpperCase()
            }
            color: root.heroAccent
            font.family: look.family
            font.pixelSize: Style.space(12)
            font.bold: true
            font.letterSpacing: 1.1
          }
        }

        PlainText {
          width: parent.width
          text: {
            if (!root.nextEv) return ""
            if (root.nextEv.allDay) return strings.t("time.allDayShort")
            if (ctl.nextLive) {
              return Model.formatShortDelta(Number(root.nextEv.endEpoch) - ctl.nowSec, root.fmtNum, root.t)
            }
            return Model.formatShortDelta(Number(root.nextEv.startEpoch) - ctl.nowSec, root.fmtNum, root.t)
          }
          color: ctl.nextUrgent ? look.urgent : look.fg
          font.family: look.family
          font.pixelSize: Style.space(36)
          font.bold: true
          elide: Text.ElideRight
        }
      }

      // Subtle vertical hairline between countdown and details
      Rectangle {
        id: heroRule
        anchors.left: metricCol.right
        anchors.leftMargin: Style.space(12)
        anchors.top: parent.top
        anchors.bottom: parent.bottom
        anchors.topMargin: Style.space(3)
        anchors.bottomMargin: Style.space(3)
        width: 1
        color: look.line
      }

      // Right event title + time + service/calendar metadata
      Column {
        id: detailsCol
        anchors.left: heroRule.right
        anchors.leftMargin: Style.space(16)
        anchors.right: parent.right
        anchors.verticalCenter: parent.verticalCenter
        spacing: Style.space(6)

        PlainText {
          width: parent.width
          text: root.nextEv ? String(root.nextEv.title || "") : ""
          color: look.fg
          font.family: look.family
          font.pixelSize: Style.space(20)
          font.bold: true
          wrapMode: Text.WordWrap
          maximumLineCount: 2
          elide: Text.ElideRight
        }

        Row {
          width: parent.width
          spacing: Style.space(7)

          PlainText {
            text: Model.iconForEvent(root.nextEv)
            color: root.heroAccent
            font.family: look.family
            font.pixelSize: Style.space(15)
            anchors.verticalCenter: parent.verticalCenter
          }

          PlainText {
            width: Math.max(20, parent.width - Style.space(24))
            text: Model.formatTimeRange(root.nextEv, root.formatLocale, root.t)
              + (Model.eventMetaLine(root.nextEv, root.t) ? " · " + Model.eventMetaLine(root.nextEv, root.t) : "")
            color: look.dim
            font.family: look.family
            font.pixelSize: Style.space(14)
            elide: Text.ElideRight
            anchors.verticalCenter: parent.verticalCenter
          }
        }

        PlainText {
          visible: root.nextEv !== null && Boolean(root.nextEv.physicalLocation) && root.nextEv.eventType === "meeting"
          width: parent.width
          text: Model.ICONS.map + " " + (root.nextEv ? String(root.nextEv.physicalLocation || "") : "")
          color: look.subtle
          font.family: look.family
          font.pixelSize: Style.space(13)
          elide: Text.ElideRight
        }
      }
    }

    // Live elapsed progress bar
    Rectangle {
      visible: ctl.nextLive
      width: parent.width
      height: Style.space(3)
      radius: 1
      color: look.line

      Rectangle {
        width: parent.width * Math.max(0.03, Math.min(1, root.liveProgress))
        height: parent.height
        radius: 1
        color: root.heroAccent

        Behavior on width {
          NumberAnimation { duration: Style.duration(220); easing.type: Easing.OutCubic }
        }
      }
    }

    // Hero Actions — primary stock Button + quiet secondary Buttons
    Flow {
      width: parent.width
      spacing: Style.space(8)
      visible: root.nextEv !== null && Array.isArray(root.nextEv.actions) && root.nextEv.actions.length > 0

      Repeater {
        model: root.nextEv && Array.isArray(root.nextEv.actions) ? root.nextEv.actions : []
        delegate: Ui.Button {
          required property var modelData
          selected: Boolean(modelData.isPrimary)
          bordered: Boolean(modelData.isPrimary)
          iconText: Model.iconForAction(modelData.icon)
          text: Model.neutralizeText(modelData.label || "", 36)
          fontSize: Style.space(14)
          iconSize: Style.space(15)
          horizontalPadding: Style.space(14)
          verticalPadding: Style.space(7)
          onClicked: ctl.runAction(root.nextEv, modelData)
        }
      }
    }
  }

  Ui.PanelSeparator {
    visible: root.nextEv !== null && root.groups.length > 0
    width: parent.width
  }

  // ---- Editorial Schedule Timeline
  Flickable {
    id: scheduleScroll
    visible: root.groups.length > 0
    width: parent.width
    height: Math.min(timelineCol.implicitHeight, Style.space(360))
    contentWidth: width
    contentHeight: timelineCol.implicitHeight
    clip: true
    boundsBehavior: Flickable.StopAtBounds
    interactive: contentHeight > height

    Column {
      id: timelineCol
      width: scheduleScroll.width
      spacing: Style.space(14)

      Repeater {
        model: root.groups
        delegate: Column {
          id: daySection
          required property var modelData
          width: timelineCol.width
          spacing: Style.space(4)

          Ui.PanelSectionHeader {
            text: String(daySection.modelData.label || "").toUpperCase()
            fontSize: Style.space(12.5)
            font.letterSpacing: 1.0
            bottomPadding: Style.space(4)
          }

          Repeater {
            model: daySection.modelData.items
            delegate: Ui.CursorSurface {
              id: evRow
              required property var modelData
              readonly property bool isSelected: root.selectedEventId === modelData.id
              readonly property bool isNext: root.nextEv !== null && root.nextEv.id === modelData.id
              readonly property bool isLive: Model.isEventLive(modelData, ctl.nowSec)

              width: daySection.width
              implicitHeight: rowCol.implicitHeight + Style.space(16)
              hasCursor: rowMouse.containsMouse
              current: evRow.isSelected

              MouseArea {
                id: rowMouse
                anchors.fill: parent
                hoverEnabled: true
                cursorShape: Qt.PointingHandCursor
                onClicked: root.selectEvent(evRow.isSelected ? "" : evRow.modelData.id)
                onDoubleClicked: {
                  if (evRow.modelData.primaryAction) ctl.runAction(evRow.modelData, evRow.modelData.primaryAction)
                }
              }

              Column {
                id: rowCol
                anchors.left: parent.left
                anchors.right: parent.right
                anchors.top: parent.top
                anchors.margins: Style.space(8)
                spacing: Style.space(8)

                Item {
                  width: parent.width
                  height: Math.max(timeLbl.implicitHeight, textCol.implicitHeight, quickBtn.visible ? quickBtn.implicitHeight : 0)

                  // Left monospace start time
                  PlainText {
                    id: timeLbl
                    anchors.left: parent.left
                    anchors.verticalCenter: parent.verticalCenter
                    width: Style.space(56)
                    text: Model.formatStartTime(evRow.modelData, root.formatLocale, root.t)
                    color: evRow.isLive ? look.urgent : (evRow.isNext ? look.fg : look.dim)
                    font.family: look.family
                    font.pixelSize: Style.space(14)
                    font.bold: evRow.isNext || evRow.isLive
                  }

                  // Vertical type/calendar rail
                  Rectangle {
                    id: rail
                    anchors.left: timeLbl.right
                    anchors.leftMargin: Style.space(4)
                    anchors.verticalCenter: parent.verticalCenter
                    width: Style.space(3)
                    height: Math.max(Style.space(28), textCol.implicitHeight - Style.space(2))
                    radius: 1.5
                    color: evRow.isLive ? look.urgent
                      : (evRow.modelData.eventType === "meeting" || evRow.modelData.eventType === "note"
                        ? look.accent : look.a(look.fg, 0.25))
                  }

                  // Title & single-line metadata
                  Column {
                    id: textCol
                    anchors.left: rail.right
                    anchors.leftMargin: Style.space(12)
                    anchors.right: quickBtn.visible ? quickBtn.left : parent.right
                    anchors.rightMargin: quickBtn.visible ? Style.space(8) : 0
                    anchors.verticalCenter: parent.verticalCenter
                    spacing: Style.space(2)

                    PlainText {
                      width: parent.width
                      text: String(evRow.modelData.title || "")
                      color: look.fg
                      font.family: look.family
                      font.pixelSize: Style.space(15)
                      font.bold: evRow.isNext || evRow.isSelected
                      elide: Text.ElideRight
                    }

                    PlainText {
                      visible: text !== ""
                      width: parent.width
                      text: Model.eventMetaLine(evRow.modelData, root.t)
                      color: look.dim
                      font.family: look.family
                      font.pixelSize: Style.space(13)
                      elide: Text.ElideRight
                    }
                  }

                  // Quiet trailing primary action icon
                  Ui.PanelActionButton {
                    id: quickBtn
                    visible: evRow.modelData.primaryAction !== null && evRow.modelData.primaryAction !== undefined
                    anchors.right: parent.right
                    anchors.verticalCenter: parent.verticalCenter
                    fontSize: Style.space(16)
                    size: Style.space(30)
                    iconText: evRow.modelData.primaryAction ? Model.iconForAction(evRow.modelData.primaryAction.icon) : ""
                    tooltipText: evRow.modelData.primaryAction ? Model.neutralizeText(evRow.modelData.primaryAction.label || "", 48) : ""
                    opacity: (rowMouse.containsMouse || evRow.isSelected || evRow.isNext) ? 1.0 : 0.45
                    Behavior on opacity { NumberAnimation { duration: Style.duration(100) } }
                    onClicked: ctl.runAction(evRow.modelData, evRow.modelData.primaryAction)
                  }
                }

                // Expanded inline actions when row is selected
                Flow {
                  visible: evRow.isSelected && Array.isArray(evRow.modelData.actions) && evRow.modelData.actions.length > 0
                  x: Style.space(74)
                  width: Math.max(40, parent.width - Style.space(74))
                  spacing: Style.space(6)

                  Repeater {
                    model: evRow.isSelected && Array.isArray(evRow.modelData.actions) ? evRow.modelData.actions : []
                    delegate: Ui.Button {
                      required property var modelData
                      selected: Boolean(modelData.isPrimary)
                      bordered: Boolean(modelData.isPrimary)
                      iconText: Model.iconForAction(modelData.icon)
                      text: Model.neutralizeText(modelData.label || "", 32)
                      fontSize: Style.space(13)
                      iconSize: Style.space(14)
                      horizontalPadding: Style.space(10)
                      verticalPadding: Style.space(5)
                      onClicked: ctl.runAction(evRow.modelData, modelData)
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  }
}
