import QtQuick
import qs.Commons
import qs.Commons as Commons
import qs.Ui as Ui
import "Model.js" as Model

// Event Types & Custom Action Rules sub-view with spacious typography and native controls.
Column {
  id: root

  required property QtObject look
  required property QtObject ctl
  required property QtObject strings

  property bool addRuleOpen: false
  property string draftEventType: "meeting"
  property string draftActionKind: "obsidian_note"
  property bool draftPrimary: false
  readonly property bool editing: ruleNameField.activeFocus || titleMatchField.activeFocus
    || calMatchField.activeFocus || actionLabelField.activeFocus || templateField.activeFocus

  spacing: Style.space(16)

  readonly property var eventTypeDefs: [
    { id: "meeting", labelKey: "type.meeting", icon: Model.ICONS.video },
    { id: "note", labelKey: "type.note", icon: Model.ICONS.note },
    { id: "location", labelKey: "type.location", icon: Model.ICONS.map },
    { id: "focus", labelKey: "type.focus", icon: Model.ICONS.focus },
    { id: "general", labelKey: "type.general", icon: Model.ICONS.calendarClock }
  ]

  function toggleAddForm() {
    root.addRuleOpen = !root.addRuleOpen
  }

  function cyclePreferredForType(evType) {
    var prefs = Object.assign({}, (ctl.config && ctl.config.preferredActionByType) ? ctl.config.preferredActionByType : {})
    var cur = String(prefs[evType] || "auto")
    var ring = ["auto"]
    if (evType === "meeting") ring.push("builtin:join_meeting", "builtin:open_note", "builtin:obsidian_note")
    else if (evType === "note") ring.push("builtin:open_note", "builtin:obsidian_note")
    else if (evType === "location") ring.push("builtin:open_maps")
    else if (evType === "focus") ring.push("builtin:obsidian_note")
    var rules = (ctl.config && ctl.config.rules) ? ctl.config.rules : []
    for (var i = 0; i < rules.length; i++) {
      var r = rules[i]
      if (!r || !r.enabled) continue
      var types = (r.match && r.match.eventTypes) ? r.match.eventTypes : []
      if (types.length === 0 || types.indexOf(evType) >= 0) ring.push("rule:" + r.id)
    }
    var idx = ring.indexOf(cur)
    var next = ring[(idx + 1) % ring.length]
    prefs[evType] = next
    ctl.saveConfigPatch({ preferredActionByType: prefs }, false)
  }

  function preferredLabel(prefId) {
    var p = String(prefId || "auto")
    if (p === "auto") return strings.t("actions.prefAuto")
    if (p === "builtin:join_meeting") return strings.t("actions.prefJoin")
    if (p === "builtin:open_note") return strings.t("actions.prefNote")
    if (p === "builtin:obsidian_note") return strings.t("actions.prefObsidian")
    if (p === "builtin:open_maps") return strings.t("actions.prefMaps")
    if (p.indexOf("rule:") === 0) {
      var rid = p.slice(5)
      var rules = (ctl.config && ctl.config.rules) ? ctl.config.rules : []
      for (var i = 0; i < rules.length; i++) {
        if (rules[i] && rules[i].id === rid) return Model.neutralizeText(rules[i].name || rid, 28)
      }
    }
    return Model.neutralizeText(p, 28)
  }

  function applyPreset(presetKind) {
    root.addRuleOpen = true
    if (presetKind === "obsidian") {
      root.draftEventType = "meeting"
      root.draftActionKind = "obsidian_note"
      root.draftPrimary = false
      ruleNameField.text = "Meeting Note"
      titleMatchField.text = ""
      calMatchField.text = ""
      actionLabelField.text = "Take Note"
      templateField.text = "Meetings/{date} {title}"
    } else if (presetKind === "command") {
      root.draftEventType = "focus"
      root.draftActionKind = "command"
      root.draftPrimary = true
      ruleNameField.text = "Focus Mode Script"
      titleMatchField.text = ""
      calMatchField.text = ""
      actionLabelField.text = "Start Focus"
      templateField.text = "omarchy-notification-send 'Focus' {title}"
    } else {
      root.draftEventType = "any"
      root.draftActionKind = "open_url"
      root.draftPrimary = false
      ruleNameField.text = "Open Standup Doc"
      titleMatchField.text = "Standup"
      calMatchField.text = ""
      actionLabelField.text = "Standup Doc"
      templateField.text = "https://notion.so/"
    }
  }

  function submitRule() {
    if (!ruleNameField.text.trim() || !templateField.text.trim()) return
    var iconMap = { open_url: "open", obsidian_note: "notebook", command: "terminal", copy_text: "link", notify: "bell" }
    ctl.upsertRule({
      name: ruleNameField.text.trim(),
      enabled: true,
      primary: root.draftPrimary,
      priority: 60,
      match: {
        eventTypes: root.draftEventType === "any" ? [] : [root.draftEventType],
        titleContains: titleMatchField.text.trim(),
        calendarContains: calMatchField.text.trim()
      },
      action: {
        kind: root.draftActionKind,
        label: actionLabelField.text.trim() || ruleNameField.text.trim(),
        icon: iconMap[root.draftActionKind] || "bolt",
        template: templateField.text.trim()
      }
    })
    root.addRuleOpen = false
    ruleNameField.text = ""
    titleMatchField.text = ""
    calMatchField.text = ""
    actionLabelField.text = ""
    templateField.text = ""
  }

  // ---- Inline New Rule Form
  Column {
    visible: root.addRuleOpen
    width: parent.width
    spacing: Style.space(10)

    Ui.PanelSectionHeader {
      text: strings.t("actions.addRule").toUpperCase()
      fontSize: Style.space(12.5)
      font.letterSpacing: 0.9
    }

    Ui.TextField {
      id: ruleNameField
      width: parent.width
      font.pixelSize: Style.space(14)
      placeholderText: strings.t("actions.ruleNamePlaceholder")
    }

    PlainText {
      text: strings.t("actions.matchEventType")
      color: look.dim
      font.family: look.family
      font.pixelSize: Style.space(13)
    }

    Ui.ButtonGroup {
      focusable: false
      spacing: Style.space(6)
      fontSize: Style.space(13)
      value: root.draftEventType
      options: [
        { value: "any", label: strings.t("actions.anyType") },
        { value: "meeting", label: strings.t("type.meeting") },
        { value: "note", label: strings.t("type.note") },
        { value: "location", label: strings.t("type.location") },
        { value: "focus", label: strings.t("type.focus") }
      ]
      onChanged: function(v) { root.draftEventType = v }
    }

    Row {
      width: parent.width
      spacing: Style.space(8)

      Ui.TextField {
        id: titleMatchField
        width: (parent.width - Style.space(8)) / 2
        font.pixelSize: Style.space(14)
        placeholderText: strings.t("actions.titleKeyword")
      }

      Ui.TextField {
        id: calMatchField
        width: (parent.width - Style.space(8)) / 2
        font.pixelSize: Style.space(14)
        placeholderText: strings.t("actions.calendarKeyword")
      }
    }

    PlainText {
      text: strings.t("actions.actionKind")
      color: look.dim
      font.family: look.family
      font.pixelSize: Style.space(13)
    }

    Ui.ButtonGroup {
      focusable: false
      spacing: Style.space(6)
      fontSize: Style.space(13)
      value: root.draftActionKind
      options: [
        { value: "open_url", label: "URL", icon: Model.ICONS.open },
        { value: "obsidian_note", label: "Obsidian", icon: Model.ICONS.notebook },
        { value: "command", label: "Cmd", icon: Model.ICONS.terminal },
        { value: "copy_text", label: "Copy", icon: Model.ICONS.link }
      ]
      onChanged: function(v) { root.draftActionKind = v }
    }

    Ui.TextField {
      id: actionLabelField
      width: parent.width
      font.pixelSize: Style.space(14)
      placeholderText: strings.t("actions.buttonLabelPlaceholder")
    }

    Ui.TextField {
      id: templateField
      width: parent.width
      font.pixelSize: Style.space(14)
      placeholderText: root.draftActionKind === "obsidian_note"
        ? "Meetings/{date} {title}"
        : (root.draftActionKind === "command"
          ? "my-script --title {title} --url {meeting_url}"
          : "https://... ({title_url}, {date}, {meeting_url})")
    }

    PlainText {
      width: parent.width
      wrapMode: Text.WordWrap
      text: strings.t("actions.placeholderHint")
      color: look.subtle
      font.family: look.family
      font.pixelSize: Style.space(12.5)
    }

    Item {
      width: parent.width
      height: Math.max(primRow.implicitHeight, saveRuleBtn.implicitHeight)

      Row {
        id: primRow
        anchors.left: parent.left
        anchors.verticalCenter: parent.verticalCenter
        spacing: Style.space(10)

        Ui.ToggleSwitch {
          checked: root.draftPrimary
          trackHeight: Style.space(20)
          anchors.verticalCenter: parent.verticalCenter
          onToggled: root.draftPrimary = !root.draftPrimary
        }

        PlainText {
          text: strings.t("actions.setAsPrimary")
          color: look.fg
          font.family: look.family
          font.pixelSize: Style.space(14)
          anchors.verticalCenter: parent.verticalCenter
        }
      }

      Ui.Button {
        id: saveRuleBtn
        anchors.right: parent.right
        anchors.verticalCenter: parent.verticalCenter
        bordered: true
        selected: true
        iconText: Model.ICONS.check
        text: strings.t("common.save")
        fontSize: Style.space(14)
        iconSize: Style.space(15)
        horizontalPadding: Style.space(16)
        verticalPadding: Style.space(7)
        onClicked: root.submitRule()
      }
    }

    Ui.PanelSeparator { width: parent.width }
  }

  // ---- Preferred Default Action Per Event Type
  Column {
    visible: !root.addRuleOpen
    width: parent.width
    spacing: Style.space(6)

    Ui.PanelSectionHeader {
      text: strings.t("actions.preferredByType").toUpperCase()
      fontSize: Style.space(12.5)
      font.letterSpacing: 1.0
    }

    Repeater {
      model: root.eventTypeDefs
      delegate: Item {
        required property var modelData
        readonly property string curPref: (ctl.config && ctl.config.preferredActionByType && ctl.config.preferredActionByType[modelData.id])
          ? String(ctl.config.preferredActionByType[modelData.id]) : "auto"
        width: parent.width
        height: Style.space(38)

        Row {
          anchors.left: parent.left
          anchors.verticalCenter: parent.verticalCenter
          spacing: Style.space(10)

          PlainText {
            text: modelData.icon
            color: curPref !== "auto" ? look.accent : look.dim
            font.family: look.family
            font.pixelSize: Style.space(16)
            anchors.verticalCenter: parent.verticalCenter
          }

          PlainText {
            text: strings.t(modelData.labelKey)
            color: look.fg
            font.family: look.family
            font.pixelSize: Style.space(14.5)
            anchors.verticalCenter: parent.verticalCenter
          }
        }

        Ui.Button {
          anchors.right: parent.right
          anchors.verticalCenter: parent.verticalCenter
          bordered: true
          selected: curPref !== "auto"
          text: root.preferredLabel(curPref) + " " + Model.ICONS.chevronDown
          fontSize: Style.space(13)
          horizontalPadding: Style.space(12)
          verticalPadding: Style.space(5)
          onClicked: root.cyclePreferredForType(modelData.id)
        }
      }
    }
  }

  Ui.PanelSeparator {
    visible: !root.addRuleOpen
    width: parent.width
  }

  // ---- Custom Rules List & Quick Presets
  Column {
    width: parent.width
    spacing: Style.space(8)

    Ui.PanelSectionHeader {
      text: strings.t("actions.customRules").toUpperCase()
      fontSize: Style.space(12.5)
      font.letterSpacing: 1.0
    }

    Row {
      visible: !root.addRuleOpen
      width: parent.width
      spacing: Style.space(8)

      Ui.Button {
        bordered: true
        iconText: Model.ICONS.notebook
        text: "Obsidian"
        fontSize: Style.space(13.5)
        iconSize: Style.space(15)
        horizontalPadding: Style.space(12)
        verticalPadding: Style.space(6)
        onClicked: root.applyPreset("obsidian")
      }
      Ui.Button {
        bordered: true
        iconText: Model.ICONS.terminal
        text: "Command"
        fontSize: Style.space(13.5)
        iconSize: Style.space(15)
        horizontalPadding: Style.space(12)
        verticalPadding: Style.space(6)
        onClicked: root.applyPreset("command")
      }
      Ui.Button {
        bordered: true
        iconText: Model.ICONS.open
        text: "URL"
        fontSize: Style.space(13.5)
        iconSize: Style.space(15)
        horizontalPadding: Style.space(12)
        verticalPadding: Style.space(6)
        onClicked: root.applyPreset("url")
      }
    }

    PlainText {
      visible: !(ctl.config && ctl.config.rules && ctl.config.rules.length > 0)
      width: parent.width
      topPadding: Style.space(4)
      text: strings.t("actions.noCustomRules")
      color: look.dim
      font.family: look.family
      font.pixelSize: Style.space(14)
    }

    Flickable {
      visible: Boolean(ctl.config && ctl.config.rules && ctl.config.rules.length > 0)
      width: parent.width
      height: Math.min(rulesCol.implicitHeight, Style.space(200))
      contentWidth: width
      contentHeight: rulesCol.implicitHeight
      clip: true
      boundsBehavior: Flickable.StopAtBounds

      Column {
        id: rulesCol
        width: parent.width
        spacing: Style.space(4)

        Repeater {
          model: (ctl.config && ctl.config.rules) ? ctl.config.rules : []
          delegate: Ui.CursorSurface {
            id: ruleRow
            required property var modelData
            width: rulesCol.width
            implicitHeight: ruleInner.implicitHeight + Style.space(14)
            hasCursor: ruleHover.containsMouse

            MouseArea {
              id: ruleHover
              anchors.fill: parent
              hoverEnabled: true
              acceptedButtons: Qt.NoButton
            }

            Item {
              id: ruleInner
              anchors.left: parent.left
              anchors.right: parent.right
              anchors.verticalCenter: parent.verticalCenter
              anchors.leftMargin: Style.space(7)
              anchors.rightMargin: Style.space(7)
              height: Math.max(ruleInfo.implicitHeight, ruleCtrls.implicitHeight)

              PlainText {
                id: ruleIcon
                anchors.left: parent.left
                anchors.verticalCenter: parent.verticalCenter
                text: Model.iconForAction(ruleRow.modelData.action ? ruleRow.modelData.action.icon : "bolt")
                color: ruleRow.modelData.enabled ? look.accent : look.subtle
                font.family: look.family
                font.pixelSize: Style.space(16)
              }

              Column {
                id: ruleInfo
                anchors.left: ruleIcon.right
                anchors.leftMargin: Style.space(10)
                anchors.right: ruleCtrls.left
                anchors.rightMargin: Style.space(8)
                anchors.verticalCenter: parent.verticalCenter
                spacing: Style.space(2)

                PlainText {
                  width: parent.width
                  text: String(ruleRow.modelData.name || "")
                  color: ruleRow.modelData.enabled ? look.fg : look.dim
                  font.family: look.family
                  font.pixelSize: Style.space(15)
                  font.bold: true
                  elide: Text.ElideRight
                }

                PlainText {
                  width: parent.width
                  text: (ruleRow.modelData.action ? String(ruleRow.modelData.action.kind || "") : "")
                    + " · " + (ruleRow.modelData.action ? String(ruleRow.modelData.action.template || "") : "")
                  color: look.dim
                  font.family: look.family
                  font.pixelSize: Style.space(12.5)
                  elide: Text.ElideRight
                }
              }

              Row {
                id: ruleCtrls
                anchors.right: parent.right
                anchors.verticalCenter: parent.verticalCenter
                spacing: Style.space(6)

                Ui.PanelActionButton {
                  iconText: ruleRow.modelData.primary ? Model.ICONS.star : Model.ICONS.starOutline
                  foreground: ruleRow.modelData.primary ? look.accent : look.dim
                  tooltipText: strings.t("actions.setAsPrimary")
                  fontSize: Style.space(16)
                  size: Style.space(30)
                  anchors.verticalCenter: parent.verticalCenter
                  onClicked: {
                    var copy = JSON.parse(JSON.stringify(ruleRow.modelData))
                    copy.primary = !copy.primary
                    ctl.upsertRule(copy)
                  }
                }

                Ui.ToggleSwitch {
                  checked: Boolean(ruleRow.modelData.enabled)
                  trackHeight: Style.space(20)
                  anchors.verticalCenter: parent.verticalCenter
                  onToggled: {
                    var copy = JSON.parse(JSON.stringify(ruleRow.modelData))
                    copy.enabled = !copy.enabled
                    ctl.upsertRule(copy)
                  }
                }

                Ui.PanelActionButton {
                  iconText: Model.ICONS.trash
                  hoverColor: look.urgent
                  fontSize: Style.space(16)
                  size: Style.space(30)
                  anchors.verticalCenter: parent.verticalCenter
                  onClicked: ctl.deleteRule(ruleRow.modelData.id)
                }
              }
            }
          }
        }
      }
    }
  }
}
