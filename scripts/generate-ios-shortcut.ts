// scripts/generate-ios-shortcut.ts
// Generates an unsigned Apple Shortcut plist for saving URLs from iOS/macOS Share Sheet
// directly to Lumin via POST /api/v1/posts.
//
// Usage:
//   bun run scripts/generate-ios-shortcut.ts
//   bun run scripts/generate-ios-shortcut.ts --base-url https://d11.me --out shortcuts/SaveToLumin.unsigned.shortcut
//
// Then sign on macOS:
//   plutil -convert binary1 shortcuts/SaveToLumin.unsigned.shortcut
//   shortcuts sign --mode anyone --input shortcuts/SaveToLumin.unsigned.shortcut --output public/shortcuts/SaveToLumin.shortcut

import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

const args = process.argv.slice(2)
function getArg(flag: string, fallback: string): string {
    const idx = args.indexOf(flag)
    return idx !== -1 && args[idx + 1] ? args[idx + 1] : fallback
}

const baseUrl = getArg('--base-url', 'https://d11.me').replace(/\/+$/, '')
const outPath = resolve(getArg('--out', 'shortcuts/SaveToLumin.unsigned.shortcut'))

function xmlEscape(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;')
}

const UUIDS = {
    token: '11111111-1111-4111-8111-111111111101',
    inputType: '11111111-1111-4111-8111-111111111102',
    typeIfGroup: '11111111-1111-4111-8111-111111111103',
    safariUrl: '11111111-1111-4111-8111-111111111104',
    pageSelection: '11111111-1111-4111-8111-111111111105',
    detectedUrls: '11111111-1111-4111-8111-111111111106',
    fallbackUrl: '11111111-1111-4111-8111-111111111107',
    emptySelection: '11111111-1111-4111-8111-111111111108',
    pageTitle: '11111111-1111-4111-8111-111111111109',
    apiResponse: '11111111-1111-4111-8111-111111111110',
    apiError: '11111111-1111-4111-8111-111111111111',
    errIfGroup: '11111111-1111-4111-8111-111111111112',
} as const

const endpoint = xmlEscape(`${baseUrl}/api/v1/posts`)
const settingsUrl = xmlEscape(`${baseUrl}/settings`)

const plistXml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
\t<key>WFWorkflowActions</key>
\t<array>
\t\t<!-- Action 0: API Token (filled automatically by Import Question on install) -->
\t\t<dict>
\t\t\t<key>WFWorkflowActionIdentifier</key>
\t\t\t<string>is.workflow.actions.gettext</string>
\t\t\t<key>WFWorkflowActionParameters</key>
\t\t\t<dict>
\t\t\t\t<key>CustomOutputName</key>
\t\t\t\t<string>Lumin API Token</string>
\t\t\t\t<key>UUID</key>
\t\t\t\t<string>${UUIDS.token}</string>
\t\t\t\t<key>WFTextActionText</key>
\t\t\t\t<string></string>
\t\t\t</dict>
\t\t</dict>

\t\t<!-- Action 1: Detect the Share Sheet input type ("Safari web page", "URL", "Text", etc.) -->
\t\t<dict>
\t\t\t<key>WFWorkflowActionIdentifier</key>
\t\t\t<string>is.workflow.actions.getitemtype</string>
\t\t\t<key>WFWorkflowActionParameters</key>
\t\t\t<dict>
\t\t\t\t<key>CustomOutputName</key>
\t\t\t\t<string>Input Type</string>
\t\t\t\t<key>UUID</key>
\t\t\t\t<string>${UUIDS.inputType}</string>
\t\t\t\t<key>WFInput</key>
\t\t\t\t<dict>
\t\t\t\t\t<key>Value</key>
\t\t\t\t\t<dict>
\t\t\t\t\t\t<key>Type</key>
\t\t\t\t\t\t<string>ExtensionInput</string>
\t\t\t\t\t</dict>
\t\t\t\t\t<key>WFSerializationType</key>
\t\t\t\t\t<string>WFTextTokenAttachment</string>
\t\t\t\t</dict>
\t\t\t</dict>
\t\t</dict>

\t\t<!-- Action 2: If Input Type contains "Safari" (WFCondition 99 = contains) -->
\t\t<dict>
\t\t\t<key>WFWorkflowActionIdentifier</key>
\t\t\t<string>is.workflow.actions.conditional</string>
\t\t\t<key>WFWorkflowActionParameters</key>
\t\t\t<dict>
\t\t\t\t<key>GroupingIdentifier</key>
\t\t\t\t<string>${UUIDS.typeIfGroup}</string>
\t\t\t\t<key>WFCondition</key>
\t\t\t\t<integer>99</integer>
\t\t\t\t<key>WFConditionalActionString</key>
\t\t\t\t<string>Safari</string>
\t\t\t\t<key>WFControlFlowMode</key>
\t\t\t\t<integer>0</integer>
\t\t\t\t<key>WFInput</key>
\t\t\t\t<dict>
\t\t\t\t\t<key>Type</key>
\t\t\t\t\t<string>Variable</string>
\t\t\t\t\t<key>Variable</key>
\t\t\t\t\t<dict>
\t\t\t\t\t\t<key>Value</key>
\t\t\t\t\t\t<dict>
\t\t\t\t\t\t\t<key>OutputName</key>
\t\t\t\t\t\t\t<string>Input Type</string>
\t\t\t\t\t\t\t<key>OutputUUID</key>
\t\t\t\t\t\t\t<string>${UUIDS.inputType}</string>
\t\t\t\t\t\t\t<key>Type</key>
\t\t\t\t\t\t\t<string>ActionOutput</string>
\t\t\t\t\t\t</dict>
\t\t\t\t\t\t<key>WFSerializationType</key>
\t\t\t\t\t\t<string>WFTextTokenAttachment</string>
\t\t\t\t\t</dict>
\t\t\t\t</dict>
\t\t\t</dict>
\t\t</dict>

\t\t<!-- Action 3 (Safari branch): Read Page URL -->
\t\t<dict>
\t\t\t<key>WFWorkflowActionIdentifier</key>
\t\t\t<string>is.workflow.actions.properties.safariwebpage</string>
\t\t\t<key>WFWorkflowActionParameters</key>
\t\t\t<dict>
\t\t\t\t<key>CustomOutputName</key>
\t\t\t\t<string>Safari URL</string>
\t\t\t\t<key>UUID</key>
\t\t\t\t<string>${UUIDS.safariUrl}</string>
\t\t\t\t<key>WFContentItemPropertyName</key>
\t\t\t\t<string>Page URL</string>
\t\t\t\t<key>WFInput</key>
\t\t\t\t<dict>
\t\t\t\t\t<key>Value</key>
\t\t\t\t\t<dict>
\t\t\t\t\t\t<key>Type</key>
\t\t\t\t\t\t<string>ExtensionInput</string>
\t\t\t\t\t</dict>
\t\t\t\t\t<key>WFSerializationType</key>
\t\t\t\t\t<string>WFTextTokenAttachment</string>
\t\t\t\t</dict>
\t\t\t</dict>
\t\t</dict>

\t\t<!-- Action 4 (Safari branch): Set BookmarkURL variable -->
\t\t<dict>
\t\t\t<key>WFWorkflowActionIdentifier</key>
\t\t\t<string>is.workflow.actions.setvariable</string>
\t\t\t<key>WFWorkflowActionParameters</key>
\t\t\t<dict>
\t\t\t\t<key>WFInput</key>
\t\t\t\t<dict>
\t\t\t\t\t<key>Value</key>
\t\t\t\t\t<dict>
\t\t\t\t\t\t<key>OutputName</key>
\t\t\t\t\t\t<string>Safari URL</string>
\t\t\t\t\t\t<key>OutputUUID</key>
\t\t\t\t\t\t<string>${UUIDS.safariUrl}</string>
\t\t\t\t\t\t<key>Type</key>
\t\t\t\t\t\t<string>ActionOutput</string>
\t\t\t\t\t</dict>
\t\t\t\t\t<key>WFSerializationType</key>
\t\t\t\t\t<string>WFTextTokenAttachment</string>
\t\t\t\t</dict>
\t\t\t\t<key>WFVariableName</key>
\t\t\t\t<string>BookmarkURL</string>
\t\t\t</dict>
\t\t</dict>

\t\t<!-- Action 5 (Safari branch): Read Highlighted Text (Page Selection) -->
\t\t<dict>
\t\t\t<key>WFWorkflowActionIdentifier</key>
\t\t\t<string>is.workflow.actions.properties.safariwebpage</string>
\t\t\t<key>WFWorkflowActionParameters</key>
\t\t\t<dict>
\t\t\t\t<key>CustomOutputName</key>
\t\t\t\t<string>Safari Selection</string>
\t\t\t\t<key>UUID</key>
\t\t\t\t<string>${UUIDS.pageSelection}</string>
\t\t\t\t<key>WFContentItemPropertyName</key>
\t\t\t\t<string>Page Selection</string>
\t\t\t\t<key>WFInput</key>
\t\t\t\t<dict>
\t\t\t\t\t<key>Value</key>
\t\t\t\t\t<dict>
\t\t\t\t\t\t<key>Type</key>
\t\t\t\t\t\t<string>ExtensionInput</string>
\t\t\t\t\t</dict>
\t\t\t\t\t<key>WFSerializationType</key>
\t\t\t\t\t<string>WFTextTokenAttachment</string>
\t\t\t\t</dict>
\t\t\t</dict>
\t\t</dict>

\t\t<!-- Action 6 (Safari branch): Set HighlightedText variable -->
\t\t<dict>
\t\t\t<key>WFWorkflowActionIdentifier</key>
\t\t\t<string>is.workflow.actions.setvariable</string>
\t\t\t<key>WFWorkflowActionParameters</key>
\t\t\t<dict>
\t\t\t\t<key>WFInput</key>
\t\t\t\t<dict>
\t\t\t\t\t<key>Value</key>
\t\t\t\t\t<dict>
\t\t\t\t\t\t<key>OutputName</key>
\t\t\t\t\t\t<string>Safari Selection</string>
\t\t\t\t\t\t<key>OutputUUID</key>
\t\t\t\t\t\t<string>${UUIDS.pageSelection}</string>
\t\t\t\t\t\t<key>Type</key>
\t\t\t\t\t\t<string>ActionOutput</string>
\t\t\t\t\t</dict>
\t\t\t\t\t<key>WFSerializationType</key>
\t\t\t\t\t<string>WFTextTokenAttachment</string>
\t\t\t\t</dict>
\t\t\t\t<key>WFVariableName</key>
\t\t\t\t<string>HighlightedText</string>
\t\t\t</dict>
\t\t</dict>

\t\t<!-- Action 7: Otherwise (non-Safari apps: Indigo, Chrome, X, Messages, etc.) -->
\t\t<dict>
\t\t\t<key>WFWorkflowActionIdentifier</key>
\t\t\t<string>is.workflow.actions.conditional</string>
\t\t\t<key>WFWorkflowActionParameters</key>
\t\t\t<dict>
\t\t\t\t<key>GroupingIdentifier</key>
\t\t\t\t<string>${UUIDS.typeIfGroup}</string>
\t\t\t\t<key>WFControlFlowMode</key>
\t\t\t\t<integer>1</integer>
\t\t\t</dict>
\t\t</dict>

\t\t<!-- Action 8 (Non-Safari branch): Extract URL(s) from Share Sheet input -->
\t\t<dict>
\t\t\t<key>WFWorkflowActionIdentifier</key>
\t\t\t<string>is.workflow.actions.detect.link</string>
\t\t\t<key>WFWorkflowActionParameters</key>
\t\t\t<dict>
\t\t\t\t<key>CustomOutputName</key>
\t\t\t\t<string>Detected URLs</string>
\t\t\t\t<key>UUID</key>
\t\t\t\t<string>${UUIDS.detectedUrls}</string>
\t\t\t\t<key>WFInput</key>
\t\t\t\t<dict>
\t\t\t\t\t<key>Value</key>
\t\t\t\t\t<dict>
\t\t\t\t\t\t<key>attachmentsByRange</key>
\t\t\t\t\t\t<dict>
\t\t\t\t\t\t\t<key>{0, 1}</key>
\t\t\t\t\t\t\t<dict>
\t\t\t\t\t\t\t\t<key>Type</key>
\t\t\t\t\t\t\t\t<string>ExtensionInput</string>
\t\t\t\t\t\t\t</dict>
\t\t\t\t\t\t</dict>
\t\t\t\t\t\t<key>string</key>
\t\t\t\t\t\t<string>&#xFFFC;</string>
\t\t\t\t\t</dict>
\t\t\t\t\t<key>WFSerializationType</key>
\t\t\t\t\t<string>WFTextTokenString</string>
\t\t\t\t</dict>
\t\t\t</dict>
\t\t</dict>

\t\t<!-- Action 9 (Non-Safari branch): Take the first detected URL -->
\t\t<dict>
\t\t\t<key>WFWorkflowActionIdentifier</key>
\t\t\t<string>is.workflow.actions.getitemfromlist</string>
\t\t\t<key>WFWorkflowActionParameters</key>
\t\t\t<dict>
\t\t\t\t<key>CustomOutputName</key>
\t\t\t\t<string>Fallback URL</string>
\t\t\t\t<key>UUID</key>
\t\t\t\t<string>${UUIDS.fallbackUrl}</string>
\t\t\t\t<key>WFInput</key>
\t\t\t\t<dict>
\t\t\t\t\t<key>Value</key>
\t\t\t\t\t<dict>
\t\t\t\t\t\t<key>OutputName</key>
\t\t\t\t\t\t<string>Detected URLs</string>
\t\t\t\t\t\t<key>OutputUUID</key>
\t\t\t\t\t\t<string>${UUIDS.detectedUrls}</string>
\t\t\t\t\t\t<key>Type</key>
\t\t\t\t\t\t<string>ActionOutput</string>
\t\t\t\t\t</dict>
\t\t\t\t\t<key>WFSerializationType</key>
\t\t\t\t\t<string>WFTextTokenAttachment</string>
\t\t\t\t</dict>
\t\t\t\t<key>WFItemSpecifier</key>
\t\t\t\t<string>First Item</string>
\t\t\t</dict>
\t\t</dict>

\t\t<!-- Action 10 (Non-Safari branch): Set BookmarkURL variable -->
\t\t<dict>
\t\t\t<key>WFWorkflowActionIdentifier</key>
\t\t\t<string>is.workflow.actions.setvariable</string>
\t\t\t<key>WFWorkflowActionParameters</key>
\t\t\t<dict>
\t\t\t\t<key>WFInput</key>
\t\t\t\t<dict>
\t\t\t\t\t<key>Value</key>
\t\t\t\t\t<dict>
\t\t\t\t\t\t<key>OutputName</key>
\t\t\t\t\t\t<string>Fallback URL</string>
\t\t\t\t\t\t<key>OutputUUID</key>
\t\t\t\t\t\t<string>${UUIDS.fallbackUrl}</string>
\t\t\t\t\t\t<key>Type</key>
\t\t\t\t\t\t<string>ActionOutput</string>
\t\t\t\t\t</dict>
\t\t\t\t\t<key>WFSerializationType</key>
\t\t\t\t\t<string>WFTextTokenAttachment</string>
\t\t\t\t</dict>
\t\t\t\t<key>WFVariableName</key>
\t\t\t\t<string>BookmarkURL</string>
\t\t\t</dict>
\t\t</dict>

\t\t<!-- Action 11 (Non-Safari branch): Empty text for HighlightedText -->
\t\t<dict>
\t\t\t<key>WFWorkflowActionIdentifier</key>
\t\t\t<string>is.workflow.actions.gettext</string>
\t\t\t<key>WFWorkflowActionParameters</key>
\t\t\t<dict>
\t\t\t\t<key>CustomOutputName</key>
\t\t\t\t<string>Empty Selection</string>
\t\t\t\t<key>UUID</key>
\t\t\t\t<string>${UUIDS.emptySelection}</string>
\t\t\t\t<key>WFTextActionText</key>
\t\t\t\t<string></string>
\t\t\t</dict>
\t\t</dict>

\t\t<!-- Action 12 (Non-Safari branch): Set HighlightedText variable to empty -->
\t\t<dict>
\t\t\t<key>WFWorkflowActionIdentifier</key>
\t\t\t<string>is.workflow.actions.setvariable</string>
\t\t\t<key>WFWorkflowActionParameters</key>
\t\t\t<dict>
\t\t\t\t<key>WFInput</key>
\t\t\t\t<dict>
\t\t\t\t\t<key>Value</key>
\t\t\t\t\t<dict>
\t\t\t\t\t\t<key>OutputName</key>
\t\t\t\t\t\t<string>Empty Selection</string>
\t\t\t\t\t\t<key>OutputUUID</key>
\t\t\t\t\t\t<string>${UUIDS.emptySelection}</string>
\t\t\t\t\t\t<key>Type</key>
\t\t\t\t\t\t<string>ActionOutput</string>
\t\t\t\t\t</dict>
\t\t\t\t\t<key>WFSerializationType</key>
\t\t\t\t\t<string>WFTextTokenAttachment</string>
\t\t\t\t</dict>
\t\t\t\t<key>WFVariableName</key>
\t\t\t\t<string>HighlightedText</string>
\t\t\t</dict>
\t\t</dict>

\t\t<!-- Action 13: End If -->
\t\t<dict>
\t\t\t<key>WFWorkflowActionIdentifier</key>
\t\t\t<string>is.workflow.actions.conditional</string>
\t\t\t<key>WFWorkflowActionParameters</key>
\t\t\t<dict>
\t\t\t\t<key>GroupingIdentifier</key>
\t\t\t\t<string>${UUIDS.typeIfGroup}</string>
\t\t\t\t<key>WFControlFlowMode</key>
\t\t\t\t<integer>2</integer>
\t\t\t</dict>
\t\t</dict>

\t\t<!-- Action 14: Extract Page Title from Share Sheet input -->
\t\t<dict>
\t\t\t<key>WFWorkflowActionIdentifier</key>
\t\t\t<string>is.workflow.actions.getitemname</string>
\t\t\t<key>WFWorkflowActionParameters</key>
\t\t\t<dict>
\t\t\t\t<key>CustomOutputName</key>
\t\t\t\t<string>Page Title</string>
\t\t\t\t<key>UUID</key>
\t\t\t\t<string>${UUIDS.pageTitle}</string>
\t\t\t\t<key>WFInput</key>
\t\t\t\t<dict>
\t\t\t\t\t<key>Value</key>
\t\t\t\t\t<dict>
\t\t\t\t\t\t<key>Type</key>
\t\t\t\t\t\t<string>ExtensionInput</string>
\t\t\t\t\t</dict>
\t\t\t\t\t<key>WFSerializationType</key>
\t\t\t\t\t<string>WFTextTokenAttachment</string>
\t\t\t\t</dict>
\t\t\t</dict>
\t\t</dict>

\t\t<!-- Action 4: POST bookmark to Lumin /api/v1/posts -->
\t\t<dict>
\t\t\t<key>WFWorkflowActionIdentifier</key>
\t\t\t<string>is.workflow.actions.downloadurl</string>
\t\t\t<key>WFWorkflowActionParameters</key>
\t\t\t<dict>
\t\t\t\t<key>CustomOutputName</key>
\t\t\t\t<string>API Response</string>
\t\t\t\t<key>UUID</key>
\t\t\t\t<string>${UUIDS.apiResponse}</string>
\t\t\t\t<key>WFHTTPBodyType</key>
\t\t\t\t<string>JSON</string>
\t\t\t\t<key>WFHTTPHeaders</key>
\t\t\t\t<dict>
\t\t\t\t\t<key>Value</key>
\t\t\t\t\t<dict>
\t\t\t\t\t\t<key>WFDictionaryFieldValueItems</key>
\t\t\t\t\t\t<array>
\t\t\t\t\t\t\t<dict>
\t\t\t\t\t\t\t\t<key>WFItemType</key>
\t\t\t\t\t\t\t\t<integer>0</integer>
\t\t\t\t\t\t\t\t<key>WFKey</key>
\t\t\t\t\t\t\t\t<dict>
\t\t\t\t\t\t\t\t\t<key>Value</key>
\t\t\t\t\t\t\t\t\t<dict>
\t\t\t\t\t\t\t\t\t\t<key>string</key>
\t\t\t\t\t\t\t\t\t\t<string>Authorization</string>
\t\t\t\t\t\t\t\t\t</dict>
\t\t\t\t\t\t\t\t\t<key>WFSerializationType</key>
\t\t\t\t\t\t\t\t\t<string>WFTextTokenString</string>
\t\t\t\t\t\t\t\t</dict>
\t\t\t\t\t\t\t\t<key>WFValue</key>
\t\t\t\t\t\t\t\t<dict>
\t\t\t\t\t\t\t\t\t<key>Value</key>
\t\t\t\t\t\t\t\t\t<dict>
\t\t\t\t\t\t\t\t\t\t<key>attachmentsByRange</key>
\t\t\t\t\t\t\t\t\t\t<dict>
\t\t\t\t\t\t\t\t\t\t\t<key>{7, 1}</key>
\t\t\t\t\t\t\t\t\t\t\t<dict>
\t\t\t\t\t\t\t\t\t\t\t\t<key>OutputName</key>
\t\t\t\t\t\t\t\t\t\t\t\t<string>Lumin API Token</string>
\t\t\t\t\t\t\t\t\t\t\t\t<key>OutputUUID</key>
\t\t\t\t\t\t\t\t\t\t\t\t<string>${UUIDS.token}</string>
\t\t\t\t\t\t\t\t\t\t\t\t<key>Type</key>
\t\t\t\t\t\t\t\t\t\t\t\t<string>ActionOutput</string>
\t\t\t\t\t\t\t\t\t\t\t</dict>
\t\t\t\t\t\t\t\t\t\t</dict>
\t\t\t\t\t\t\t\t\t\t<key>string</key>
\t\t\t\t\t\t\t\t\t\t<string>Bearer &#xFFFC;</string>
\t\t\t\t\t\t\t\t\t</dict>
\t\t\t\t\t\t\t\t\t<key>WFSerializationType</key>
\t\t\t\t\t\t\t\t\t<string>WFTextTokenString</string>
\t\t\t\t\t\t\t\t</dict>
\t\t\t\t\t\t\t</dict>
\t\t\t\t\t\t\t<dict>
\t\t\t\t\t\t\t\t<key>WFItemType</key>
\t\t\t\t\t\t\t\t<integer>0</integer>
\t\t\t\t\t\t\t\t<key>WFKey</key>
\t\t\t\t\t\t\t\t<dict>
\t\t\t\t\t\t\t\t\t<key>Value</key>
\t\t\t\t\t\t\t\t\t<dict>
\t\t\t\t\t\t\t\t\t\t<key>string</key>
\t\t\t\t\t\t\t\t\t\t<string>Content-Type</string>
\t\t\t\t\t\t\t\t\t</dict>
\t\t\t\t\t\t\t\t\t<key>WFSerializationType</key>
\t\t\t\t\t\t\t\t\t<string>WFTextTokenString</string>
\t\t\t\t\t\t\t\t</dict>
\t\t\t\t\t\t\t\t<key>WFValue</key>
\t\t\t\t\t\t\t\t<dict>
\t\t\t\t\t\t\t\t\t<key>Value</key>
\t\t\t\t\t\t\t\t\t<dict>
\t\t\t\t\t\t\t\t\t\t<key>string</key>
\t\t\t\t\t\t\t\t\t\t<string>application/json</string>
\t\t\t\t\t\t\t\t\t</dict>
\t\t\t\t\t\t\t\t\t<key>WFSerializationType</key>
\t\t\t\t\t\t\t\t\t<string>WFTextTokenString</string>
\t\t\t\t\t\t\t\t</dict>
\t\t\t\t\t\t\t</dict>
\t\t\t\t\t\t</array>
\t\t\t\t\t</dict>
\t\t\t\t\t<key>WFSerializationType</key>
\t\t\t\t\t<string>WFDictionaryFieldValue</string>
\t\t\t\t</dict>
\t\t\t\t<key>WFHTTPMethod</key>
\t\t\t\t<string>POST</string>
\t\t\t\t<key>WFJSONValues</key>
\t\t\t\t<dict>
\t\t\t\t\t<key>Value</key>
\t\t\t\t\t<dict>
\t\t\t\t\t\t<key>WFDictionaryFieldValueItems</key>
\t\t\t\t\t\t<array>
\t\t\t\t\t\t\t<dict>
\t\t\t\t\t\t\t\t<key>WFItemType</key>
\t\t\t\t\t\t\t\t<integer>0</integer>
\t\t\t\t\t\t\t\t<key>WFKey</key>
\t\t\t\t\t\t\t\t<dict>
\t\t\t\t\t\t\t\t\t<key>Value</key>
\t\t\t\t\t\t\t\t\t<dict>
\t\t\t\t\t\t\t\t\t\t<key>string</key>
\t\t\t\t\t\t\t\t\t\t<string>url</string>
\t\t\t\t\t\t\t\t\t</dict>
\t\t\t\t\t\t\t\t\t<key>WFSerializationType</key>
\t\t\t\t\t\t\t\t\t<string>WFTextTokenString</string>
\t\t\t\t\t\t\t\t</dict>
\t\t\t\t\t\t\t\t<key>WFValue</key>
\t\t\t\t\t\t\t\t<dict>
\t\t\t\t\t\t\t\t\t<key>Value</key>
\t\t\t\t\t\t\t\t\t<dict>
\t\t\t\t\t\t\t\t\t\t<key>attachmentsByRange</key>
\t\t\t\t\t\t\t\t\t\t<dict>
\t\t\t\t\t\t\t\t\t\t\t<key>{0, 1}</key>
\t\t\t\t\t\t\t\t\t\t\t<dict>
\t\t\t\t\t\t\t\t\t\t\t\t<key>Type</key>
\t\t\t\t\t\t\t\t\t\t\t\t<string>Variable</string>
\t\t\t\t\t\t\t\t\t\t\t\t<key>VariableName</key>
\t\t\t\t\t\t\t\t\t\t\t\t<string>BookmarkURL</string>
\t\t\t\t\t\t\t\t\t\t\t</dict>
\t\t\t\t\t\t\t\t\t\t</dict>
\t\t\t\t\t\t\t\t\t\t<key>string</key>
\t\t\t\t\t\t\t\t\t\t<string>&#xFFFC;</string>
\t\t\t\t\t\t\t\t\t</dict>
\t\t\t\t\t\t\t\t\t<key>WFSerializationType</key>
\t\t\t\t\t\t\t\t\t<string>WFTextTokenString</string>
\t\t\t\t\t\t\t\t</dict>
\t\t\t\t\t\t\t</dict>
\t\t\t\t\t\t\t<dict>
\t\t\t\t\t\t\t\t<key>WFItemType</key>
\t\t\t\t\t\t\t\t<integer>0</integer>
\t\t\t\t\t\t\t\t<key>WFKey</key>
\t\t\t\t\t\t\t\t<dict>
\t\t\t\t\t\t\t\t\t<key>Value</key>
\t\t\t\t\t\t\t\t\t<dict>
\t\t\t\t\t\t\t\t\t\t<key>string</key>
\t\t\t\t\t\t\t\t\t\t<string>title</string>
\t\t\t\t\t\t\t\t\t</dict>
\t\t\t\t\t\t\t\t\t<key>WFSerializationType</key>
\t\t\t\t\t\t\t\t\t<string>WFTextTokenString</string>
\t\t\t\t\t\t\t\t</dict>
\t\t\t\t\t\t\t\t<key>WFValue</key>
\t\t\t\t\t\t\t\t<dict>
\t\t\t\t\t\t\t\t\t<key>Value</key>
\t\t\t\t\t\t\t\t\t<dict>
\t\t\t\t\t\t\t\t\t\t<key>attachmentsByRange</key>
\t\t\t\t\t\t\t\t\t\t<dict>
\t\t\t\t\t\t\t\t\t\t\t<key>{0, 1}</key>
\t\t\t\t\t\t\t\t\t\t\t<dict>
\t\t\t\t\t\t\t\t\t\t\t\t<key>OutputName</key>
\t\t\t\t\t\t\t\t\t\t\t\t<string>Page Title</string>
\t\t\t\t\t\t\t\t\t\t\t\t<key>OutputUUID</key>
\t\t\t\t\t\t\t\t\t\t\t\t<string>${UUIDS.pageTitle}</string>
\t\t\t\t\t\t\t\t\t\t\t\t<key>Type</key>
\t\t\t\t\t\t\t\t\t\t\t\t<string>ActionOutput</string>
\t\t\t\t\t\t\t\t\t\t\t</dict>
\t\t\t\t\t\t\t\t\t\t</dict>
\t\t\t\t\t\t\t\t\t\t<key>string</key>
\t\t\t\t\t\t\t\t\t\t<string>&#xFFFC;</string>
\t\t\t\t\t\t\t\t\t</dict>
\t\t\t\t\t\t\t\t\t<key>WFSerializationType</key>
\t\t\t\t\t\t\t\t\t<string>WFTextTokenString</string>
\t\t\t\t\t\t\t\t</dict>
\t\t\t\t\t\t\t</dict>
\t\t\t\t\t\t\t<dict>
\t\t\t\t\t\t\t\t<key>WFItemType</key>
\t\t\t\t\t\t\t\t<integer>0</integer>
\t\t\t\t\t\t\t\t<key>WFKey</key>
\t\t\t\t\t\t\t\t<dict>
\t\t\t\t\t\t\t\t\t<key>Value</key>
\t\t\t\t\t\t\t\t\t<dict>
\t\t\t\t\t\t\t\t\t\t<key>string</key>
\t\t\t\t\t\t\t\t\t\t<string>short_description</string>
\t\t\t\t\t\t\t\t\t</dict>
\t\t\t\t\t\t\t\t\t<key>WFSerializationType</key>
\t\t\t\t\t\t\t\t\t<string>WFTextTokenString</string>
\t\t\t\t\t\t\t\t</dict>
\t\t\t\t\t\t\t\t<key>WFValue</key>
\t\t\t\t\t\t\t\t<dict>
\t\t\t\t\t\t\t\t\t<key>Value</key>
\t\t\t\t\t\t\t\t\t<dict>
\t\t\t\t\t\t\t\t\t\t<key>attachmentsByRange</key>
\t\t\t\t\t\t\t\t\t\t<dict>
\t\t\t\t\t\t\t\t\t\t\t<key>{0, 1}</key>
\t\t\t\t\t\t\t\t\t\t\t<dict>
\t\t\t\t\t\t\t\t\t\t\t\t<key>Type</key>
\t\t\t\t\t\t\t\t\t\t\t\t<string>Variable</string>
\t\t\t\t\t\t\t\t\t\t\t\t<key>VariableName</key>
\t\t\t\t\t\t\t\t\t\t\t\t<string>HighlightedText</string>
\t\t\t\t\t\t\t\t\t\t\t</dict>
\t\t\t\t\t\t\t\t\t\t</dict>
\t\t\t\t\t\t\t\t\t\t<key>string</key>
\t\t\t\t\t\t\t\t\t\t<string>&#xFFFC;</string>
\t\t\t\t\t\t\t\t\t</dict>
\t\t\t\t\t\t\t\t\t<key>WFSerializationType</key>
\t\t\t\t\t\t\t\t\t<string>WFTextTokenString</string>
\t\t\t\t\t\t\t\t</dict>
\t\t\t\t\t\t\t</dict>
\t\t\t\t\t\t</array>
\t\t\t\t\t</dict>
\t\t\t\t\t<key>WFSerializationType</key>
\t\t\t\t\t<string>WFDictionaryFieldValue</string>
\t\t\t\t</dict>
\t\t\t\t<key>WFURL</key>
\t\t\t\t<string>${endpoint}</string>
\t\t\t</dict>
\t\t</dict>

\t\t<!-- Action 5: Read "error" field from JSON response -->
\t\t<dict>
\t\t\t<key>WFWorkflowActionIdentifier</key>
\t\t\t<string>is.workflow.actions.getvalueforkey</string>
\t\t\t<key>WFWorkflowActionParameters</key>
\t\t\t<dict>
\t\t\t\t<key>CustomOutputName</key>
\t\t\t\t<string>API Error</string>
\t\t\t\t<key>UUID</key>
\t\t\t\t<string>${UUIDS.apiError}</string>
\t\t\t\t<key>WFDictionaryKey</key>
\t\t\t\t<string>error</string>
\t\t\t\t<key>WFInput</key>
\t\t\t\t<dict>
\t\t\t\t\t<key>Value</key>
\t\t\t\t\t<dict>
\t\t\t\t\t\t<key>OutputName</key>
\t\t\t\t\t\t<string>API Response</string>
\t\t\t\t\t\t<key>OutputUUID</key>
\t\t\t\t\t\t<string>${UUIDS.apiResponse}</string>
\t\t\t\t\t\t<key>Type</key>
\t\t\t\t\t\t<string>ActionOutput</string>
\t\t\t\t\t</dict>
\t\t\t\t\t<key>WFSerializationType</key>
\t\t\t\t\t<string>WFTextTokenAttachment</string>
\t\t\t\t</dict>
\t\t\t</dict>
\t\t</dict>

\t\t<!-- Action 6: If API Error has any value -->
\t\t<dict>
\t\t\t<key>WFWorkflowActionIdentifier</key>
\t\t\t<string>is.workflow.actions.conditional</string>
\t\t\t<key>WFWorkflowActionParameters</key>
\t\t\t<dict>
\t\t\t\t<key>GroupingIdentifier</key>
\t\t\t\t<string>${UUIDS.errIfGroup}</string>
\t\t\t\t<key>WFCondition</key>
\t\t\t\t<integer>100</integer>
\t\t\t\t<key>WFControlFlowMode</key>
\t\t\t\t<integer>0</integer>
\t\t\t\t<key>WFInput</key>
\t\t\t\t<dict>
\t\t\t\t\t<key>Type</key>
\t\t\t\t\t<string>Variable</string>
\t\t\t\t\t<key>Variable</key>
\t\t\t\t\t<dict>
\t\t\t\t\t\t<key>Value</key>
\t\t\t\t\t\t<dict>
\t\t\t\t\t\t\t<key>OutputName</key>
\t\t\t\t\t\t\t<string>API Error</string>
\t\t\t\t\t\t\t<key>OutputUUID</key>
\t\t\t\t\t\t\t<string>${UUIDS.apiError}</string>
\t\t\t\t\t\t\t<key>Type</key>
\t\t\t\t\t\t\t<string>ActionOutput</string>
\t\t\t\t\t\t</dict>
\t\t\t\t\t\t<key>WFSerializationType</key>
\t\t\t\t\t\t<string>WFTextTokenAttachment</string>
\t\t\t\t\t</dict>
\t\t\t\t</dict>
\t\t\t</dict>
\t\t</dict>

\t\t<!-- Action 7: Error notification -->
\t\t<dict>
\t\t\t<key>WFWorkflowActionIdentifier</key>
\t\t\t<string>is.workflow.actions.notification</string>
\t\t\t<key>WFWorkflowActionParameters</key>
\t\t\t<dict>
\t\t\t\t<key>WFNotificationActionBody</key>
\t\t\t\t<dict>
\t\t\t\t\t<key>Value</key>
\t\t\t\t\t<dict>
\t\t\t\t\t\t<key>attachmentsByRange</key>
\t\t\t\t\t\t<dict>
\t\t\t\t\t\t\t<key>{16, 1}</key>
\t\t\t\t\t\t\t<dict>
\t\t\t\t\t\t\t\t<key>OutputName</key>
\t\t\t\t\t\t\t\t<string>API Error</string>
\t\t\t\t\t\t\t\t<key>OutputUUID</key>
\t\t\t\t\t\t\t\t<string>${UUIDS.apiError}</string>
\t\t\t\t\t\t\t\t<key>Type</key>
\t\t\t\t\t\t\t\t<string>ActionOutput</string>
\t\t\t\t\t\t\t</dict>
\t\t\t\t\t\t</dict>
\t\t\t\t\t\t<key>string</key>
\t\t\t\t\t\t<string>Could not save: &#xFFFC;</string>
\t\t\t\t\t</dict>
\t\t\t\t\t<key>WFSerializationType</key>
\t\t\t\t\t<string>WFTextTokenString</string>
\t\t\t\t</dict>
\t\t\t\t<key>WFNotificationActionTitle</key>
\t\t\t\t<string>Lumin</string>
\t\t\t</dict>
\t\t</dict>

\t\t<!-- Action 8: Otherwise -->
\t\t<dict>
\t\t\t<key>WFWorkflowActionIdentifier</key>
\t\t\t<string>is.workflow.actions.conditional</string>
\t\t\t<key>WFWorkflowActionParameters</key>
\t\t\t<dict>
\t\t\t\t<key>GroupingIdentifier</key>
\t\t\t\t<string>${UUIDS.errIfGroup}</string>
\t\t\t\t<key>WFControlFlowMode</key>
\t\t\t\t<integer>1</integer>
\t\t\t</dict>
\t\t</dict>

\t\t<!-- Action 9: Success notification -->
\t\t<dict>
\t\t\t<key>WFWorkflowActionIdentifier</key>
\t\t\t<string>is.workflow.actions.notification</string>
\t\t\t<key>WFWorkflowActionParameters</key>
\t\t\t<dict>
\t\t\t\t<key>WFNotificationActionBody</key>
\t\t\t\t<dict>
\t\t\t\t\t<key>Value</key>
\t\t\t\t\t<dict>
\t\t\t\t\t\t<key>attachmentsByRange</key>
\t\t\t\t\t\t<dict>
\t\t\t\t\t\t\t<key>{0, 1}</key>
\t\t\t\t\t\t\t<dict>
\t\t\t\t\t\t\t\t<key>OutputName</key>
\t\t\t\t\t\t\t\t<string>Page Title</string>
\t\t\t\t\t\t\t\t<key>OutputUUID</key>
\t\t\t\t\t\t\t\t<string>${UUIDS.pageTitle}</string>
\t\t\t\t\t\t\t\t<key>Type</key>
\t\t\t\t\t\t\t\t<string>ActionOutput</string>
\t\t\t\t\t\t\t</dict>
\t\t\t\t\t\t</dict>
\t\t\t\t\t\t<key>string</key>
\t\t\t\t\t\t<string>&#xFFFC;</string>
\t\t\t\t\t</dict>
\t\t\t\t\t<key>WFSerializationType</key>
\t\t\t\t\t<string>WFTextTokenString</string>
\t\t\t\t</dict>
\t\t\t\t<key>WFNotificationActionTitle</key>
\t\t\t\t<string>Saved to Lumin</string>
\t\t\t</dict>
\t\t</dict>

\t\t<!-- Action 10: End If -->
\t\t<dict>
\t\t\t<key>WFWorkflowActionIdentifier</key>
\t\t\t<string>is.workflow.actions.conditional</string>
\t\t\t<key>WFWorkflowActionParameters</key>
\t\t\t<dict>
\t\t\t\t<key>GroupingIdentifier</key>
\t\t\t\t<string>${UUIDS.errIfGroup}</string>
\t\t\t\t<key>WFControlFlowMode</key>
\t\t\t\t<integer>2</integer>
\t\t\t</dict>
\t\t</dict>
\t</array>

\t<key>WFWorkflowClientVersion</key>
\t<string>2605.0.5</string>
\t<key>WFWorkflowHasOutputFallback</key>
\t<false/>
\t<key>WFWorkflowIcon</key>
\t<dict>
\t\t<key>WFWorkflowIconGlyphNumber</key>
\t\t<integer>59761</integer>
\t\t<key>WFWorkflowIconStartColor</key>
\t\t<integer>463140863</integer>
\t\t</dict>
\t<key>WFWorkflowImportQuestions</key>
\t<array>
\t\t<dict>
\t\t\t<key>ActionIndex</key>
\t\t\t<integer>0</integer>
\t\t\t<key>Category</key>
\t\t\t<string>Parameter</string>
\t\t\t<key>DefaultValue</key>
\t\t\t<string></string>
\t\t\t<key>ParameterKey</key>
\t\t\t<string>WFTextActionText</string>
\t\t\t<key>Text</key>
\t\t\t<string>Paste your Lumin API Token (create one at ${settingsUrl} → API Tokens with the posts:write scope).</string>
\t\t</dict>
\t</array>
\t<key>WFWorkflowInputContentItemClasses</key>
\t<array>
\t\t<string>WFSafariWebPageContentItem</string>
\t\t<string>WFURLContentItem</string>
\t\t<string>WFStringContentItem</string>
\t</array>
\t<key>WFWorkflowMinimumClientVersion</key>
\t<integer>900</integer>
\t<key>WFWorkflowMinimumClientVersionString</key>
\t<string>900</string>
\t<key>WFWorkflowOutputContentItemClasses</key>
\t<array/>
\t<key>WFWorkflowTypes</key>
\t<array>
\t\t<string>ActionExtension</string>
\t\t<string>QuickActions</string>
\t</array>
</dict>
</plist>
`

mkdirSync(dirname(outPath), { recursive: true })
writeFileSync(outPath, plistXml, 'utf8')
console.log(`Generated unsigned shortcut: ${outPath}`)
