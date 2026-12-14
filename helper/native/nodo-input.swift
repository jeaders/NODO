// nodo-input: iniezione di mouse e tastiera a livello di sistema per NODO.
//
// Perché esiste: la libreria nut.js usata prima non carica su questa macchina
// (binario nativo rifiutato dalla policy di sistema) e il suo import resta
// appeso. Questo binario usa solo CoreGraphics, si compila in un secondo con
// `helper/build-native.sh` e resta in ascolto su stdin per non pagare 30 ms
// per evento.
//
// Uso:
//   nodo-input screen     -> {"width":W,"height":H}  (punti, non pixel)
//   nodo-input check      -> {"trusted":true|false}  (permesso Accessibilità)
//   nodo-input position   -> {"x":X,"y":Y}           (posizione cursore)
//   nodo-input run        -> legge righe JSON da stdin e inietta gli eventi
//
// Protocollo (una riga JSON per evento, coordinate normalizzate 0..1):
//   {"type":"mousemove","x":0.5,"y":0.5}
//   {"type":"mousedown","x":..,"y":..,"button":0}
//   {"type":"mouseup","x":..,"y":..,"button":0}
//   {"type":"click","x":..,"y":..,"button":0}
//   {"type":"dblclick","x":..,"y":..,"button":0}
//   {"type":"wheel","x":..,"y":..,"deltaY":120}
//   {"type":"keydown","code":"KeyC","key":"c","ctrlKey":true}
//   {"type":"keyup","code":"KeyC","key":"c"}
//   {"type":"text","text":"ciao"}

import ApplicationServices
import CoreGraphics
import Foundation

let mode = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "run"

func displayBounds() -> CGRect {
    return CGDisplayBounds(CGMainDisplayID())
}

func emit(_ text: String) {
    print(text)
    fflush(stdout)
}

func eventFlags(_ dict: [String: Any]) -> CGEventFlags {
    var flags: CGEventFlags = []
    if dict["ctrlKey"] as? Bool == true { flags.insert(.maskControl) }
    if dict["altKey"] as? Bool == true { flags.insert(.maskAlternate) }
    if dict["shiftKey"] as? Bool == true { flags.insert(.maskShift) }
    if dict["metaKey"] as? Bool == true { flags.insert(.maskCommand) }
    return flags
}

let keyCodes: [String: CGKeyCode] = [
    "KeyA": 0, "KeyS": 1, "KeyD": 2, "KeyF": 3, "KeyH": 4, "KeyG": 5, "KeyZ": 6,
    "KeyX": 7, "KeyC": 8, "KeyV": 9, "KeyB": 11, "KeyQ": 12, "KeyW": 13, "KeyE": 14,
    "KeyR": 15, "KeyY": 16, "KeyT": 17,
    "Digit1": 18, "Digit2": 19, "Digit3": 20, "Digit4": 21, "Digit6": 22, "Digit5": 23,
    "Equal": 24, "Digit9": 25, "Digit7": 26, "Minus": 27, "Digit8": 28, "Digit0": 29,
    "BracketRight": 30, "KeyO": 31, "KeyU": 32, "BracketLeft": 33, "KeyI": 34,
    "KeyP": 35, "Enter": 36, "KeyL": 37, "KeyJ": 38, "Quote": 39, "KeyK": 40,
    "Semicolon": 41, "Backslash": 42, "Comma": 43, "Slash": 44, "KeyN": 45,
    "KeyM": 46, "Period": 47, "Tab": 48, "Space": 49, "Backquote": 50,
    "Backspace": 51, "Escape": 53, "MetaLeft": 55, "ShiftLeft": 56, "CapsLock": 57,
    "AltLeft": 58, "ControlLeft": 59, "ShiftRight": 60, "AltRight": 61,
    "ControlRight": 62, "F1": 122, "F2": 120, "F3": 99, "F4": 118, "F5": 96,
    "F6": 97, "F7": 98, "F8": 100, "F9": 101, "F10": 109, "F11": 103, "F12": 111,
    "Home": 115, "End": 119, "PageUp": 116, "PageDown": 121, "Delete": 117,
    "ArrowLeft": 123, "ArrowRight": 124, "ArrowDown": 125, "ArrowUp": 126,
    "NumpadEnter": 76, "Insert": 114, "NumLock": 71,
]

func mouseButton(_ index: Int) -> CGMouseButton {
    switch index {
    case 1: return .center
    case 2: return .right
    default: return .left
    }
}

var pressed: Set<Int> = []

// Click count per down/up separati (il viewer manda solo down/up, mai "click"):
// senza, ogni pressione arriva con clickState 1 e il doppio click non viene
// mai riconosciuto (l'icona si seleziona ma non si apre).
var clickCount = 0
var lastClickDownAt: Date? = nil
var lastClickPoint: CGPoint = .zero
var currentClickState: Int64 = 1

func clickStateForDown(at point: CGPoint) -> Int64 {
    let now = Date()
    if let last = lastClickDownAt,
       now.timeIntervalSince(last) < 0.5,
       hypot(point.x - lastClickPoint.x, point.y - lastClickPoint.y) < 6 {
        clickCount += 1
    } else {
        clickCount = 1
    }
    lastClickDownAt = now
    lastClickPoint = point
    currentClickState = Int64(min(clickCount, 3))
    return currentClickState
}

func postMouse(_ type: CGEventType, _ point: CGPoint, _ button: CGMouseButton, clickState: Int64 = 1) {
    guard let event = CGEvent(
        mouseEventSource: nil,
        mouseType: type,
        mouseCursorPosition: point,
        mouseButton: button
    ) else { return }
    event.setIntegerValueField(.mouseEventClickState, value: clickState)
    event.post(tap: .cghidEventTap)
}

func point(from dict: [String: Any]) -> CGPoint {
    let bounds = displayBounds()
    let nx = (dict["x"] as? Double) ?? 0
    let ny = (dict["y"] as? Double) ?? 0
    let clampedX = min(max(nx, 0), 1)
    let clampedY = min(max(ny, 0), 1)
    return CGPoint(
        x: bounds.origin.x + clampedX * bounds.width,
        y: bounds.origin.y + clampedY * bounds.height
    )
}

func postKey(_ virtualKey: CGKeyCode, down: Bool, flags: CGEventFlags, text: String? = nil) {
    guard let event = CGEvent(keyboardEventSource: nil, virtualKey: virtualKey, keyDown: down) else { return }
    event.flags = flags
    if let text = text, !text.isEmpty {
        var utf16 = Array(text.utf16)
        event.keyboardSetUnicodeString(stringLength: utf16.count, unicodeString: &utf16)
    }
    event.post(tap: .cghidEventTap)
}

func handle(_ dict: [String: Any]) {
    guard let type = dict["type"] as? String else { return }
    let p = point(from: dict)
    let buttonIndex = (dict["button"] as? Int) ?? 0
    let button = mouseButton(buttonIndex)
    let flags = eventFlags(dict)

    switch type {
    case "mousemove":
        let dragType: CGEventType
        if pressed.contains(0) {
            dragType = .leftMouseDragged
        } else if pressed.contains(2) {
            dragType = .rightMouseDragged
        } else if pressed.contains(1) {
            dragType = .otherMouseDragged
        } else {
            dragType = .mouseMoved
        }
        postMouse(dragType, p, .left)

    case "mousedown":
        pressed.insert(buttonIndex)
        let downType: CGEventType = buttonIndex == 2 ? .rightMouseDown : (buttonIndex == 1 ? .otherMouseDown : .leftMouseDown)
        postMouse(downType, p, button, clickState: clickStateForDown(at: p))
        // Down/up troppo ravvicinati (due HTTP consecutivi) a volte vengono
        // fusi dal sistema: 20 ms di separazione come un click umano veloce.
        usleep(20_000)

    case "mouseup":
        pressed.remove(buttonIndex)
        let upType: CGEventType = buttonIndex == 2 ? .rightMouseUp : (buttonIndex == 1 ? .otherMouseUp : .leftMouseUp)
        postMouse(upType, p, button, clickState: currentClickState)

    case "click":
        let downType: CGEventType = buttonIndex == 2 ? .rightMouseDown : (buttonIndex == 1 ? .otherMouseDown : .leftMouseDown)
        let upType: CGEventType = buttonIndex == 2 ? .rightMouseUp : (buttonIndex == 1 ? .otherMouseUp : .leftMouseUp)
        postMouse(downType, p, button, clickState: 1)
        usleep(20_000)
        postMouse(upType, p, button, clickState: 1)

    case "dblclick":
        let downType: CGEventType = buttonIndex == 2 ? .rightMouseDown : .leftMouseDown
        let upType: CGEventType = buttonIndex == 2 ? .rightMouseUp : .leftMouseUp
        postMouse(downType, p, button, clickState: 1)
        postMouse(upType, p, button, clickState: 1)
        postMouse(downType, p, button, clickState: 2)
        postMouse(upType, p, button, clickState: 2)

    case "wheel":
        let delta = (dict["deltaY"] as? Double) ?? 0
        if delta != 0 {
            // La rotella positiva scorre in alto; il browser manda positivo in giù.
            let amount = Int32(max(-3200, min(3200, -delta)))
            if let event = CGEvent(
                scrollWheelEvent2Source: nil,
                units: .pixel,
                wheelCount: 1,
                wheel1: amount,
                wheel2: 0,
                wheel3: 0
            ) {
                event.location = p
                event.post(tap: .cghidEventTap)
            }
        }

    case "keydown":
        let code = (dict["code"] as? String) ?? ""
        if let virtualKey = keyCodes[code] {
            postKey(virtualKey, down: true, flags: flags)
            // Senza modificatori il tasto va rilasciato subito, altrimenti non
            // viene digitato nulla. Con Ctrl/Alt/Meta resta premuto per le
            // scorciatoie, e viene rilasciato dal keyup.
            if flags.isEmpty {
                postKey(virtualKey, down: false, flags: [])
            }
        } else if let key = dict["key"] as? String, key.count == 1 {
            postKey(0, down: true, flags: flags, text: key)
            postKey(0, down: false, flags: flags)
        }

    case "keyup":
        let code = (dict["code"] as? String) ?? ""
        if let virtualKey = keyCodes[code] {
            postKey(virtualKey, down: false, flags: [])
        }
        // Rilascia i modificatori che il client dichiara sollevati: senza questo
        // restavano premuti e la tastiera remota sembrava bloccata.
        if dict["ctrlKey"] as? Bool != true { postKey(keyCodes["ControlLeft"] ?? 59, down: false, flags: []) }
        if dict["altKey"] as? Bool != true { postKey(keyCodes["AltLeft"] ?? 58, down: false, flags: []) }
        if dict["shiftKey"] as? Bool != true { postKey(keyCodes["ShiftLeft"] ?? 56, down: false, flags: []) }
        if dict["metaKey"] as? Bool != true { postKey(keyCodes["MetaLeft"] ?? 55, down: false, flags: []) }

    case "text":
        if let text = dict["text"] as? String, !text.isEmpty {
            postKey(0, down: true, flags: [], text: text)
            postKey(0, down: false, flags: [])
        }

    case "releaseall":
        // Il viewer ha smesso di controllare (toggle, Esc, perdita di focus):
        // rilascia pulsanti e modificatori, altrimenti restano premuti sul remoto.
        for buttonIndex in pressed.sorted() {
            let upType: CGEventType = buttonIndex == 2 ? .rightMouseUp : (buttonIndex == 1 ? .otherMouseUp : .leftMouseUp)
            postMouse(upType, p, mouseButton(buttonIndex))
        }
        pressed.removeAll()
        for code in ["ControlLeft", "AltLeft", "ShiftLeft", "MetaLeft", "ControlRight", "AltRight", "ShiftRight", "MetaRight"] {
            if let virtualKey = keyCodes[code] {
                postKey(virtualKey, down: false, flags: [])
            }
        }

    default:
        break
    }
}

switch mode {
case "screen":
    let bounds = displayBounds()
    emit("{\"width\":\(Int(bounds.width)),\"height\":\(Int(bounds.height))}")
    exit(0)

case "check":
    emit("{\"trusted\":\(AXIsProcessTrusted() ? "true" : "false")}")
    exit(0)

case "position":
    if let event = CGEvent(source: nil) {
        let location = event.location
        emit("{\"x\":\(Int(location.x)),\"y\":\(Int(location.y))}")
    } else {
        emit("{\"error\":\"posizione non leggibile\"}")
    }
    exit(0)

default:
    while let line = readLine(strippingNewline: true) {
        guard !line.isEmpty,
              let data = line.data(using: .utf8),
              let dict = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            continue
        }
        handle(dict)
    }
    exit(0)
}
