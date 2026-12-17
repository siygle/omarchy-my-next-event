import QtQuick
import qs.Commons
import qs.Commons as Commons
import qs.Ui as Ui
import "Model.js" as Model

// Calendars & Sync Preferences sub-view with spacious typography and native controls.
Column {
  id: root

  required property QtObject look
  required property QtObject ctl
  required property QtObject strings

  property bool addFormOpen: false
  property string draftProvider: "ics_url"
  readonly property bool editing: nameField.activeFocus || urlField.activeFocus
    || userField.activeFocus || secretField.activeFocus
    || clientIdField.activeFocus || extraField.activeFocus || vaultField.activeFocus

  spacing: Style.space(16)

  readonly property var providerOptions: [
    { id: "ics_url", label: "Link / ICS", icon: Model.ICONS.calendar },
    { id: "google_oauth", label: "Google", icon: Model.ICONS.google },
    { id: "microsoft_oauth", label: "Outlook", icon: Model.ICONS.microsoft },
    { id: "icloud_caldav", label: "iCloud", icon: Model.ICONS.apple },
    { id: "caldav", label: "CalDAV", icon: Model.ICONS.cloudSync },
    { id: "ics_file", label: "Local .ics", icon: Model.ICONS.note }
  ]

  function toggleAddForm() {
    root.addFormOpen = !root.addFormOpen
    if (root.addFormOpen) root.resetDraft()
  }

  function resetDraft() {
    nameField.text = ""
    urlField.text = draftProvider === "icloud_caldav" ? "https://caldav.icloud.com/" : ""
    userField.text = ""
    secretField.text = ""
    clientIdField.text = ""
    extraField.text = draftProvider === "google_oauth" ? "primary" : (draftProvider === "microsoft_oauth" ? "common" : "")
  }

  function submitDraft() {
    var p = root.draftProvider
    var payload = {
      name: nameField.text.trim() || Model.providerLabel(p),
      provider: p,
      enabled: true
    }
    if (p === "ics_url") {
      if (!urlField.text.trim()) return
      payload.url = urlField.text.trim()
    } else if (p === "ics_file") {
      if (!urlField.text.trim()) return
      payload.filePath = urlField.text.trim()
    } else if (p === "icloud_caldav" || p === "caldav") {
      if (!userField.text.trim()) return
      payload.url = urlField.text.trim() || "https://caldav.icloud.com/"
      payload.username = userField.text.trim()
      if (secretField.text.trim()) payload.secret = { password: secretField.text.trim() }
    } else if (p === "google_oauth") {
      if (!clientIdField.text.trim()) return
      payload.clientId = clientIdField.text.trim()
      payload.calendarId = extraField.text.trim() || "primary"
      if (secretField.text.trim()) payload.secret = { clientSecret: secretField.text.trim() }
    } else if (p === "microsoft_oauth") {
      if (!clientIdField.text.trim()) return
      payload.clientId = clientIdField.text.trim()
      payload.tenantId = extraField.text.trim() || "common"
      if (secretField.text.trim()) payload.secret = { clientSecret: secretField.text.trim() }
    }
    ctl.upsertSource(payload)
    root.addFormOpen = false
    root.resetDraft()
  }

  // ---- Inline Add Calendar Form
  Column {
    visible: root.addFormOpen
    width: parent.width
    spacing: Style.space(10)

    Ui.PanelSectionHeader {
      text: strings.t("calendars.vendorLabel").toUpperCase()
      fontSize: Style.space(12.5)
      font.letterSpacing: 0.9
    }

    Grid {
      width: parent.width
      columns: 3
      columnSpacing: Style.space(8)
      rowSpacing: Style.space(8)

      Repeater {
        model: root.providerOptions
        delegate: Ui.Button {
          required property var modelData
          width: Math.floor((parent.width - Style.space(16)) / 3)
          bordered: true
          selected: root.draftProvider === modelData.id
          iconText: modelData.icon
          text: modelData.label
          fontSize: Style.space(13)
          iconSize: Style.space(15)
          horizontalPadding: Style.space(8)
          verticalPadding: Style.space(7)
          onClicked: {
            root.draftProvider = modelData.id
            root.resetDraft()
          }
        }
      }
    }

    Ui.TextField {
      id: nameField
      width: parent.width
      font.pixelSize: Style.space(14)
      placeholderText: strings.t("calendars.namePlaceholder")
    }

    Ui.TextField {
      id: urlField
      visible: root.draftProvider === "ics_url" || root.draftProvider === "ics_file" || root.draftProvider === "caldav" || root.draftProvider === "icloud_caldav"
      width: parent.width
      font.pixelSize: Style.space(14)
      placeholderText: root.draftProvider === "ics_file"
        ? "/path/to/calendar.ics"
        : (root.draftProvider === "ics_url" ? "https://... (Google subscribe / embed, Outlook, iCloud webcal, .ics)" : "https://caldav.icloud.com/")
    }

    Ui.TextField {
      id: userField
      visible: root.draftProvider === "icloud_caldav" || root.draftProvider === "caldav"
      width: parent.width
      font.pixelSize: Style.space(14)
      placeholderText: root.draftProvider === "icloud_caldav" ? "Apple ID email" : "CalDAV username"
    }

    Ui.TextField {
      id: clientIdField
      visible: root.draftProvider === "google_oauth" || root.draftProvider === "microsoft_oauth"
      width: parent.width
      font.pixelSize: Style.space(14)
      placeholderText: strings.t("calendars.clientIdPlaceholder")
    }

    Ui.TextField {
      id: extraField
      visible: root.draftProvider === "google_oauth" || root.draftProvider === "microsoft_oauth"
      width: parent.width
      font.pixelSize: Style.space(14)
      placeholderText: root.draftProvider === "google_oauth" ? "Calendar ID (default: primary)" : "Tenant ID (default: common)"
    }

    Ui.TextField {
      id: secretField
      visible: root.draftProvider === "icloud_caldav" || root.draftProvider === "caldav" || root.draftProvider === "google_oauth" || root.draftProvider === "microsoft_oauth"
      width: parent.width
      font.pixelSize: Style.space(14)
      password: true
      placeholderText: (root.draftProvider === "icloud_caldav" || root.draftProvider === "caldav")
        ? strings.t("calendars.appPasswordPlaceholder")
        : strings.t("calendars.clientSecretOptional")
    }

    PlainText {
      width: parent.width
      wrapMode: Text.WordWrap
      text: root.draftProvider === "ics_url"
        ? strings.t("calendars.hintIcs")
        : (root.draftProvider === "icloud_caldav"
          ? strings.t("calendars.hintIcloud")
          : ((root.draftProvider === "google_oauth" || root.draftProvider === "microsoft_oauth")
            ? strings.t("calendars.hintOauth") : strings.t("calendars.hintLocal")))
      color: look.dim
      font.family: look.family
      font.pixelSize: Style.space(12.5)
    }

    Row {
      anchors.right: parent.right
      spacing: Style.space(8)

      Ui.Button {
        bordered: true
        selected: true
        iconText: Model.ICONS.check
        text: strings.t("common.save")
        fontSize: Style.space(14)
        iconSize: Style.space(15)
        horizontalPadding: Style.space(16)
        verticalPadding: Style.space(7)
        onClicked: root.submitDraft()
      }
    }

    Ui.PanelSeparator { width: parent.width }
  }

  // ---- Configured Sources Section
  Column {
    width: parent.width
    spacing: Style.space(6)

    Ui.PanelSectionHeader {
      text: strings.t("calendars.sectionTitle").toUpperCase()
      fontSize: Style.space(12.5)
      font.letterSpacing: 1.0
    }

    PlainText {
      visible: (ctl.sources || []).length === 0
      width: parent.width
      topPadding: Style.space(4)
      bottomPadding: Style.space(4)
      text: strings.t("calendars.noneConfigured")
      color: look.dim
      font.family: look.family
      font.pixelSize: Style.space(14)
    }

    Flickable {
      visible: (ctl.sources || []).length > 0
      width: parent.width
      height: Math.min(srcCol.implicitHeight, Style.space(200))
      contentWidth: width
      contentHeight: srcCol.implicitHeight
      clip: true
      boundsBehavior: Flickable.StopAtBounds

      Column {
        id: srcCol
        width: parent.width
        spacing: Style.space(4)

        Repeater {
          model: ctl.sources || []
          delegate: Ui.CursorSurface {
            id: srcRow
            required property var modelData
            readonly property bool isOAuth: modelData.provider === "google_oauth" || modelData.provider === "microsoft_oauth"
            width: srcCol.width
            implicitHeight: srcInner.implicitHeight + Style.space(14)
            hasCursor: srcHover.containsMouse

            MouseArea {
              id: srcHover
              anchors.fill: parent
              hoverEnabled: true
              acceptedButtons: Qt.NoButton
            }

            Column {
              id: srcInner
              anchors.left: parent.left
              anchors.right: parent.right
              anchors.top: parent.top
              anchors.margins: Style.space(7)
              spacing: Style.space(4)

              Item {
                width: parent.width
                height: Math.max(srcInfo.implicitHeight, srcControls.implicitHeight)

                PlainText {
                  id: srcIcon
                  anchors.left: parent.left
                  anchors.verticalCenter: parent.verticalCenter
                  text: Model.iconForProvider(srcRow.modelData.provider)
                  color: srcRow.modelData.enabled ? look.accent : look.subtle
                  font.family: look.family
                  font.pixelSize: Style.space(18)
                }

                Column {
                  id: srcInfo
                  anchors.left: srcIcon.right
                  anchors.leftMargin: Style.space(12)
                  anchors.right: srcControls.left
                  anchors.rightMargin: Style.space(10)
                  anchors.verticalCenter: parent.verticalCenter
                  spacing: Style.space(2)

                  PlainText {
                    width: parent.width
                    text: String(srcRow.modelData.name || "")
                    color: srcRow.modelData.enabled ? look.fg : look.dim
                    font.family: look.family
                    font.pixelSize: Style.space(15)
                    font.bold: true
                    elide: Text.ElideRight
                  }

                  PlainText {
                    width: parent.width
                    text: Model.providerLabel(srcRow.modelData.provider)
                      + (srcRow.isOAuth ? (srcRow.modelData.authenticated ? " · " + strings.t("calendars.connected") : " · " + strings.t("calendars.needsAuth")) : "")
                    color: look.dim
                    font.family: look.family
                    font.pixelSize: Style.space(12.5)
                    elide: Text.ElideRight
                  }
                }

                Row {
                  id: srcControls
                  anchors.right: parent.right
                  anchors.verticalCenter: parent.verticalCenter
                  spacing: Style.space(6)

                  Ui.Button {
                    visible: srcRow.isOAuth
                    bordered: true
                    selected: !srcRow.modelData.authenticated
                    text: ctl.authInProgress && ctl.authSourceId === srcRow.modelData.id ? "…" : strings.t("calendars.auth")
                    fontSize: Style.space(13)
                    horizontalPadding: Style.space(10)
                    verticalPadding: Style.space(4)
                    anchors.verticalCenter: parent.verticalCenter
                    onClicked: ctl.startOAuth(srcRow.modelData.id)
                  }

                  Ui.ToggleSwitch {
                    checked: Boolean(srcRow.modelData.enabled)
                    trackHeight: Style.space(20)
                    anchors.verticalCenter: parent.verticalCenter
                    onToggled: {
                      var copy = Object.assign({}, srcRow.modelData)
                      copy.enabled = !copy.enabled
                      ctl.upsertSource(copy)
                    }
                  }

                  Ui.PanelActionButton {
                    iconText: Model.ICONS.trash
                    hoverColor: look.urgent
                    fontSize: Style.space(16)
                    size: Style.space(30)
                    anchors.verticalCenter: parent.verticalCenter
                    onClicked: ctl.deleteSource(srcRow.modelData.id)
                  }
                }
              }

              PlainText {
                visible: Boolean(srcRow.modelData.lastError)
                width: parent.width
                wrapMode: Text.WordWrap
                text: String(srcRow.modelData.lastError || "")
                color: look.urgent
                font.family: look.family
                font.pixelSize: Style.space(12.5)
              }
            }
          }
        }
      }
    }
  }

  Ui.PanelSeparator { width: parent.width }

  // ---- Sync & Preferences Section
  Column {
    width: parent.width
    spacing: Style.space(12)

    Ui.PanelSectionHeader {
      text: strings.t("settings.title").toUpperCase()
      fontSize: Style.space(12.5)
      font.letterSpacing: 1.0
    }

    // Background sync interval
    Item {
      width: parent.width
      height: Math.max(syncLbl.implicitHeight, syncGroup.implicitHeight)

      PlainText {
        id: syncLbl
        anchors.left: parent.left
        anchors.verticalCenter: parent.verticalCenter
        text: strings.t("settings.autoRefresh")
        color: look.fg
        font.family: look.family
        font.pixelSize: Style.space(14.5)
      }

      Ui.ButtonGroup {
        id: syncGroup
        anchors.right: parent.right
        anchors.verticalCenter: parent.verticalCenter
        focusable: false
        spacing: Style.space(6)
        fontSize: Style.space(13)
        value: String(ctl.config ? ctl.config.refreshMinutes : 5)
        options: [
          { value: "0", label: strings.t("settings.manual") },
          { value: "5", label: strings.t("time.shortMinutes").arg(Commons.I18n.formatNumber(5)) },
          { value: "15", label: strings.t("time.shortMinutes").arg(Commons.I18n.formatNumber(15)) },
          { value: "30", label: strings.t("time.shortMinutes").arg(Commons.I18n.formatNumber(30)) }
        ]
        onChanged: function(v) { ctl.saveConfigPatch({ refreshMinutes: Number(v) }, false) }
      }
    }

    // Show all-day events
    Item {
      width: parent.width
      height: Math.max(allDayLbl.implicitHeight, allDaySw.implicitHeight)

      PlainText {
        id: allDayLbl
        anchors.left: parent.left
        anchors.verticalCenter: parent.verticalCenter
        text: strings.t("settings.showAllDay")
        color: look.fg
        font.family: look.family
        font.pixelSize: Style.space(14.5)
      }

      Ui.ToggleSwitch {
        id: allDaySw
        anchors.right: parent.right
        anchors.verticalCenter: parent.verticalCenter
        trackHeight: Style.space(22)
        checked: Boolean(ctl.config && ctl.config.showAllDay)
        onToggled: ctl.saveConfigPatch({ showAllDay: !(ctl.config && ctl.config.showAllDay) }, false)
      }
    }

    // Desktop reminders
    Item {
      width: parent.width
      height: Math.max(remLbl.implicitHeight, remSw.implicitHeight)

      PlainText {
        id: remLbl
        anchors.left: parent.left
        anchors.verticalCenter: parent.verticalCenter
        text: Number(ctl.config ? ctl.config.notifyBeforeMinutes : 0) > 0
          ? strings.t("settings.notifyOn").arg(Commons.I18n.formatNumber(ctl.config.notifyBeforeMinutes))
          : strings.t("settings.notifyOff")
        color: look.fg
        font.family: look.family
        font.pixelSize: Style.space(14.5)
      }

      Ui.ToggleSwitch {
        id: remSw
        anchors.right: parent.right
        anchors.verticalCenter: parent.verticalCenter
        trackHeight: Style.space(22)
        checked: Number(ctl.config ? ctl.config.notifyBeforeMinutes : 0) > 0
        onToggled: {
          var cur = Number(ctl.config ? ctl.config.notifyBeforeMinutes : 0)
          ctl.saveConfigPatch({ notifyBeforeMinutes: cur > 0 ? 0 : 5 }, false)
        }
      }
    }

    // Demo preview toggle
    Item {
      width: parent.width
      height: Math.max(demoLbl.implicitHeight, demoSw.implicitHeight)

      PlainText {
        id: demoLbl
        anchors.left: parent.left
        anchors.verticalCenter: parent.verticalCenter
        text: strings.t("settings.demoPreview")
        color: look.fg
        font.family: look.family
        font.pixelSize: Style.space(14.5)
      }

      Ui.ToggleSwitch {
        id: demoSw
        anchors.right: parent.right
        anchors.verticalCenter: parent.verticalCenter
        trackHeight: Style.space(22)
        checked: ctl.demoMode
        onToggled: ctl.setDemoMode(!ctl.demoMode)
      }
    }

    // Obsidian vault input
    Row {
      width: parent.width
      spacing: Style.space(8)

      Ui.TextField {
        id: vaultField
        width: parent.width - saveVaultBtn.implicitWidth - Style.space(8)
        font.pixelSize: Style.space(14)
        text: ctl.config ? String(ctl.config.obsidianVault || "") : ""
        placeholderText: strings.t("settings.obsidianVaultPlaceholder")
        onAccepted: ctl.saveConfigPatch({ obsidianVault: vaultField.text.trim() }, false)
      }

      Ui.PanelActionButton {
        id: saveVaultBtn
        bordered: true
        iconText: Model.ICONS.check
        tooltipText: strings.t("common.save")
        fontSize: Style.space(16)
        size: Style.space(34)
        anchors.verticalCenter: parent.verticalCenter
        onClicked: ctl.saveConfigPatch({ obsidianVault: vaultField.text.trim() }, false)
      }
    }
  }
}
