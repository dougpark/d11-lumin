// scripts/generate-ios-shortcut.ts
// Generates an unsigned universal Apple Shortcut plist for saving from iOS/macOS Share Sheet:
//   - Safari web pages, URLs, and text -> POST /api/v1/posts (Lumin Bookmarks)
//   - Screenshots, photos, images, PDFs, and files -> POST /api/v1/inbox (Lumin Drive /Inbox)
//
// Usage:
//   bun run scripts/generate-ios-shortcut.ts
//   bun run scripts/generate-ios-shortcut.ts --base-url https://d11.me --out shortcuts/SaveToLumin.unsigned.shortcut
//
// Then sign on macOS:
//   plutil -convert binary1 shortcuts/SaveToLumin.unsigned.shortcut -o shortcuts/SaveToLumin.binary.shortcut
//   shortcuts sign --mode anyone --input shortcuts/SaveToLumin.binary.shortcut --output public/shortcuts/SaveToLumin.shortcut
//   rm shortcuts/SaveToLumin.binary.shortcut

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

let uuidCounter = 0
function nextUuid(): string {
    uuidCounter += 1
    return `11111111-1111-4111-8111-${String(uuidCounter).padStart(12, '0')}`
}

type Ref =
    | { kind: 'ext' }
    | { kind: 'output'; name: string; uuid: string }
    | { kind: 'var'; name: string }

function refDict(ref: Ref): string {
    if (ref.kind === 'ext') {
        return `<dict><key>Type</key><string>ExtensionInput</string></dict>`
    }
    if (ref.kind === 'var') {
        return `<dict><key>Type</key><string>Variable</string><key>VariableName</key><string>${xmlEscape(ref.name)}</string></dict>`
    }
    return `<dict><key>OutputName</key><string>${xmlEscape(ref.name)}</string><key>OutputUUID</key><string>${ref.uuid}</string><key>Type</key><string>ActionOutput</string></dict>`
}

function attachment(ref: Ref): string {
    return `<dict><key>Value</key>${refDict(ref)}<key>WFSerializationType</key><string>WFTextTokenAttachment</string></dict>`
}

function tokenString(prefix: string, ref?: Ref): string {
    if (!ref) {
        return `<dict><key>Value</key><dict><key>string</key><string>${xmlEscape(prefix)}</string></dict><key>WFSerializationType</key><string>WFTextTokenString</string></dict>`
    }
    return `<dict><key>Value</key><dict><key>attachmentsByRange</key><dict><key>{${prefix.length}, 1}</key>${refDict(ref)}</dict><key>string</key><string>${xmlEscape(prefix)}&#xFFFC;</string></dict><key>WFSerializationType</key><string>WFTextTokenString</string></dict>`
}

function dictTextItem(key: string, valueXml: string): string {
    return `<dict><key>WFItemType</key><integer>0</integer><key>WFKey</key>${tokenString(key)}<key>WFValue</key>${valueXml}</dict>`
}

function dictFileItem(key: string, ref: Ref): string {
    return `<dict><key>WFItemType</key><integer>5</integer><key>WFKey</key>${tokenString(key)}<key>WFValue</key>${attachment(ref)}</dict>`
}

function dictField(items: string[]): string {
    return `<dict><key>Value</key><dict><key>WFDictionaryFieldValueItems</key><array>${items.join('')}</array></dict><key>WFSerializationType</key><string>WFDictionaryFieldValue</string></dict>`
}

function action(identifier: string, paramsXml: string): string {
    return `<dict><key>WFWorkflowActionIdentifier</key><string>${identifier}</string><key>WFWorkflowActionParameters</key><dict>${paramsXml}</dict></dict>`
}

function textAction(text: string, outputName: string): { xml: string; ref: Ref } {
    const uuid = nextUuid()
    const xml = action(
        'is.workflow.actions.gettext',
        `<key>CustomOutputName</key><string>${xmlEscape(outputName)}</string><key>UUID</key><string>${uuid}</string><key>WFTextActionText</key><string>${xmlEscape(text)}</string>`,
    )
    return { xml, ref: { kind: 'output', name: outputName, uuid } }
}

function setVar(varName: string, ref: Ref): string {
    return action(
        'is.workflow.actions.setvariable',
        `<key>WFInput</key>${attachment(ref)}<key>WFVariableName</key><string>${xmlEscape(varName)}</string>`,
    )
}

function getFirstItem(input: Ref, outputName: string): { xml: string; ref: Ref } {
    const uuid = nextUuid()
    const xml = action(
        'is.workflow.actions.getitemfromlist',
        `<key>CustomOutputName</key><string>${xmlEscape(outputName)}</string><key>UUID</key><string>${uuid}</string><key>WFInput</key>${attachment(input)}<key>WFItemSpecifier</key><string>First Item</string>`,
    )
    return { xml, ref: { kind: 'output', name: outputName, uuid } }
}

function getType(input: Ref, outputName: string): { xml: string; ref: Ref } {
    const uuid = nextUuid()
    const xml = action(
        'is.workflow.actions.getitemtype',
        `<key>CustomOutputName</key><string>${xmlEscape(outputName)}</string><key>UUID</key><string>${uuid}</string><key>WFInput</key>${attachment(input)}`,
    )
    return { xml, ref: { kind: 'output', name: outputName, uuid } }
}

function getName(input: Ref, outputName: string): { xml: string; ref: Ref } {
    const uuid = nextUuid()
    const xml = action(
        'is.workflow.actions.getitemname',
        `<key>CustomOutputName</key><string>${xmlEscape(outputName)}</string><key>UUID</key><string>${uuid}</string><key>WFInput</key>${attachment(input)}`,
    )
    return { xml, ref: { kind: 'output', name: outputName, uuid } }
}

function safariProp(propName: string, input: Ref, outputName: string): { xml: string; ref: Ref } {
    const uuid = nextUuid()
    const xml = action(
        'is.workflow.actions.properties.safariwebpage',
        `<key>CustomOutputName</key><string>${xmlEscape(outputName)}</string><key>UUID</key><string>${uuid}</string><key>WFContentItemPropertyName</key><string>${xmlEscape(propName)}</string><key>WFInput</key>${attachment(input)}`,
    )
    return { xml, ref: { kind: 'output', name: outputName, uuid } }
}

function detectLinks(input: Ref, outputName: string): { xml: string; ref: Ref } {
    const uuid = nextUuid()
    const xml = action(
        'is.workflow.actions.detect.link',
        `<key>CustomOutputName</key><string>${xmlEscape(outputName)}</string><key>UUID</key><string>${uuid}</string><key>WFInput</key>${tokenString('', input)}`,
    )
    return { xml, ref: { kind: 'output', name: outputName, uuid } }
}

function getDictKey(input: Ref, key: string, outputName: string): { xml: string; ref: Ref } {
    const uuid = nextUuid()
    const xml = action(
        'is.workflow.actions.getvalueforkey',
        `<key>CustomOutputName</key><string>${xmlEscape(outputName)}</string><key>UUID</key><string>${uuid}</string><key>WFDictionaryKey</key><string>${xmlEscape(key)}</string><key>WFInput</key>${attachment(input)}`,
    )
    return { xml, ref: { kind: 'output', name: outputName, uuid } }
}

function ifStart(groupUuid: string, input: Ref, condition: number, matchText?: string): string {
    const matchXml = matchText !== undefined
        ? `<key>WFConditionalActionString</key><string>${xmlEscape(matchText)}</string>`
        : ''
    return action(
        'is.workflow.actions.conditional',
        `<key>GroupingIdentifier</key><string>${groupUuid}</string><key>WFCondition</key><integer>${condition}</integer>${matchXml}<key>WFControlFlowMode</key><integer>0</integer><key>WFInput</key><dict><key>Type</key><string>Variable</string><key>Variable</key>${attachment(input)}</dict>`,
    )
}

function ifElse(groupUuid: string): string {
    return action(
        'is.workflow.actions.conditional',
        `<key>GroupingIdentifier</key><string>${groupUuid}</string><key>WFControlFlowMode</key><integer>1</integer>`,
    )
}

function ifEnd(groupUuid: string): string {
    return action(
        'is.workflow.actions.conditional',
        `<key>GroupingIdentifier</key><string>${groupUuid}</string><key>WFControlFlowMode</key><integer>2</integer>`,
    )
}

function notify(title: string, bodyPrefix: string, bodyRef: Ref): string {
    return action(
        'is.workflow.actions.notification',
        `<key>WFNotificationActionBody</key>${tokenString(bodyPrefix, bodyRef)}<key>WFNotificationActionTitle</key><string>${xmlEscape(title)}</string>`,
    )
}

// ── Build Shortcut Actions ────────────────────────────────────────────────────

const postsEndpoint = `${baseUrl}/api/v1/posts`
const inboxEndpoint = `${baseUrl}/api/v1/inbox`
const settingsUrl = `${baseUrl}/settings`
const extInput: Ref = { kind: 'ext' }
const actions: string[] = []

// Action 0: API Token (filled automatically by Import Question on install)
const token = textAction('', 'Lumin API Token')
actions.push(token.xml)

// Action 1–2: Inspect type of first shared item ("Safari web page", "URL", "Text", "PNG image", "PDF", etc.)
const firstInput = getFirstItem(extInput, 'First Input')
actions.push(firstInput.xml)
const inputType = getType(firstInput.ref, 'Input Type')
actions.push(inputType.xml)

// Branch on Input Type
const safariIf = nextUuid()
const urlIf = nextUuid()
const textIf = nextUuid()

// If Input Type contains "Safari" (99 = contains)
actions.push(ifStart(safariIf, inputType.ref, 99, 'Safari'))
const safariUrl = safariProp('Page URL', extInput, 'Safari URL')
actions.push(safariUrl.xml, setVar('BookmarkURL', safariUrl.ref))
const safariSel = safariProp('Page Selection', extInput, 'Safari Selection')
actions.push(safariSel.xml, setVar('HighlightedText', safariSel.ref))
const modeBm1 = textAction('bookmark', 'Mode Bookmark')
actions.push(modeBm1.xml, setVar('SaveMode', modeBm1.ref))

// Otherwise: check if URL (4 = is)
actions.push(ifElse(safariIf))
actions.push(ifStart(urlIf, inputType.ref, 4, 'URL'))
const urlLinks = detectLinks(extInput, 'Detected URLs')
const urlFirst = getFirstItem(urlLinks.ref, 'Fallback URL')
const emptySel1 = textAction('', 'Empty Selection')
const modeBm2 = textAction('bookmark', 'Mode Bookmark')
actions.push(
    urlLinks.xml,
    urlFirst.xml,
    setVar('BookmarkURL', urlFirst.ref),
    emptySel1.xml,
    setVar('HighlightedText', emptySel1.ref),
    modeBm2.xml,
    setVar('SaveMode', modeBm2.ref),
)

// Otherwise: check if Text (99 = contains)
actions.push(ifElse(urlIf))
actions.push(ifStart(textIf, inputType.ref, 99, 'Text'))
const textLinks = detectLinks(extInput, 'Detected URLs')
const textFirst = getFirstItem(textLinks.ref, 'Fallback URL')
const emptySel2 = textAction('', 'Empty Selection')
const modeBm3 = textAction('bookmark', 'Mode Bookmark')
actions.push(
    textLinks.xml,
    textFirst.xml,
    setVar('BookmarkURL', textFirst.ref),
    emptySel2.xml,
    setVar('HighlightedText', emptySel2.ref),
    modeBm3.xml,
    setVar('SaveMode', modeBm3.ref),
)

// Otherwise: Image, Screenshot, Photo, PDF, or File -> Drive Inbox
actions.push(ifElse(textIf))
const modeInbox = textAction('inbox', 'Mode Inbox')
actions.push(modeInbox.xml, setVar('SaveMode', modeInbox.ref))

actions.push(ifEnd(textIf), ifEnd(urlIf), ifEnd(safariIf))

// Execute upload based on SaveMode
const modeIf = nextUuid()
const saveModeVar: Ref = { kind: 'var', name: 'SaveMode' }
actions.push(ifStart(modeIf, saveModeVar, 4, 'inbox'))

// Inbox branch: Repeat with Each shared image/PDF/file and POST multipart/form-data to /api/v1/inbox
const repeatGroup = nextUuid()
const repeatItem: Ref = { kind: 'var', name: 'Repeat Item' }
actions.push(
    action(
        'is.workflow.actions.repeat.each',
        `<key>GroupingIdentifier</key><string>${repeatGroup}</string><key>WFControlFlowMode</key><integer>0</integer><key>WFInput</key>${attachment(extInput)}`,
    ),
)

const uploadedName = getName(repeatItem, 'Uploaded File')
actions.push(uploadedName.xml)

const inboxRespUuid = nextUuid()
const inboxRespRef: Ref = { kind: 'output', name: 'Inbox Response', uuid: inboxRespUuid }
actions.push(
    action(
        'is.workflow.actions.downloadurl',
        `<key>CustomOutputName</key><string>Inbox Response</string>`
        + `<key>UUID</key><string>${inboxRespUuid}</string>`
        + `<key>WFHTTPBodyType</key><string>File</string>`
        + `<key>WFHTTPHeaders</key>${dictField([
            dictTextItem('Authorization', tokenString('Bearer ', token.ref)),
            dictTextItem('X-Filename', tokenString('', uploadedName.ref)),
        ])}`
        + `<key>WFHTTPMethod</key><string>POST</string>`
        + `<key>WFRequestVariable</key>${attachment(repeatItem)}`
        + `<key>WFURL</key><string>${xmlEscape(inboxEndpoint)}</string>`,
    ),
)

const inboxErr = getDictKey(inboxRespRef, 'error', 'Inbox Error')
actions.push(inboxErr.xml)
const inboxErrIf = nextUuid()
actions.push(
    ifStart(inboxErrIf, inboxErr.ref, 100),
    notify('Lumin', 'Could not save: ', inboxErr.ref),
    ifElse(inboxErrIf),
    notify('Saved to Lumin Inbox', '', uploadedName.ref),
    ifEnd(inboxErrIf),
    action(
        'is.workflow.actions.repeat.each',
        `<key>GroupingIdentifier</key><string>${repeatGroup}</string><key>WFControlFlowMode</key><integer>2</integer>`,
    ),
)

// Bookmark branch: POST JSON to /api/v1/posts
actions.push(ifElse(modeIf))
const pageTitle = getName(extInput, 'Page Title')
actions.push(pageTitle.xml)

const apiRespUuid = nextUuid()
const apiRespRef: Ref = { kind: 'output', name: 'API Response', uuid: apiRespUuid }
actions.push(
    action(
        'is.workflow.actions.downloadurl',
        `<key>CustomOutputName</key><string>API Response</string>`
        + `<key>UUID</key><string>${apiRespUuid}</string>`
        + `<key>WFHTTPBodyType</key><string>JSON</string>`
        + `<key>WFHTTPHeaders</key>${dictField([
            dictTextItem('Authorization', tokenString('Bearer ', token.ref)),
            dictTextItem('Content-Type', tokenString('application/json')),
        ])}`
        + `<key>WFHTTPMethod</key><string>POST</string>`
        + `<key>WFJSONValues</key>${dictField([
            dictTextItem('url', tokenString('', { kind: 'var', name: 'BookmarkURL' })),
            dictTextItem('title', tokenString('', pageTitle.ref)),
            dictTextItem('short_description', tokenString('', { kind: 'var', name: 'HighlightedText' })),
        ])}`
        + `<key>WFURL</key><string>${xmlEscape(postsEndpoint)}</string>`,
    ),
)

const apiErr = getDictKey(apiRespRef, 'error', 'API Error')
actions.push(apiErr.xml)
const apiErrIf = nextUuid()
actions.push(
    ifStart(apiErrIf, apiErr.ref, 100),
    notify('Lumin', 'Could not save: ', apiErr.ref),
    ifElse(apiErrIf),
    notify('Saved to Lumin', '', pageTitle.ref),
    ifEnd(apiErrIf),
    ifEnd(modeIf),
)

const plistXml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
\t<key>WFWorkflowActions</key>
\t<array>
\t\t${actions.join('\n\t\t')}
\t</array>
\t<key>WFWorkflowClientVersion</key>
\t<string>2605.0.5</string>
\t<key>WFWorkflowHasOutputFallback</key>
\t<false/>
\t<key>WFWorkflowIcon</key>
\t<dict>
\t\t<key>WFWorkflowIconGlyphNumber</key>
\t\t<integer>59722</integer>
\t\t<key>WFWorkflowIconStartColor</key>
\t\t<integer>463140863</integer>
\t</dict>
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
\t\t\t<string>Paste your Lumin API Token (create one at ${xmlEscape(settingsUrl)} → API Tokens with the posts:write scope).</string>
\t\t</dict>
\t</array>
\t<key>WFWorkflowInputContentItemClasses</key>
\t<array>
\t\t<string>WFSafariWebPageContentItem</string>
\t\t<string>WFURLContentItem</string>
\t\t<string>WFStringContentItem</string>
\t\t<string>WFImageContentItem</string>
\t\t<string>WFPhotoMediaContentItem</string>
\t\t<string>WFPDFContentItem</string>
\t\t<string>WFGenericFileContentItem</string>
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
console.log(`Generated unsigned shortcut: ${outPath} (${actions.length} actions)`)
