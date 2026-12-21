"""Small input vocabulary for an isolated browser. No URLs, scripts, files or browser commands."""

import math
import re

KEYS = {"Escape", "Space", "Enter", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight",
        "Backspace", "Delete", "Home", "End", "Shift", "Tab", "PageUp", "PageDown"}
BUTTONS = ("left", "middle", "right")


def numeric(value):
    return type(value) in (int, float) and -100000 <= value <= 100000 and math.isfinite(value)


def viewport(message):
    if isinstance(message, dict) and message.get("type") == "size":
        w, h = message.get("width"), message.get("height")
        if type(w) is int and type(h) is int and 240 <= w <= 1920 and 200 <= h <= 1080:
            return {"width": w, "height": h}
    return None


def point(message, size):
    x, y = message.get("x"), message.get("y")
    if not numeric(x) or not numeric(y) or not (0 <= x <= 1 and 0 <= y <= 1):
        return None
    return x * (size["width"] - 1), y * (size["height"] - 1)


class DisplayInput:
    def __init__(self, page, cdp):
        self.page = page
        self.cdp = cdp
        self.buttons = set()
        self.keys = set()
        self.touch_count = 0

    async def accept(self, message):
        if not isinstance(message, dict):
            return
        kind = message.get("type")
        size = self.page.viewport_size
        if kind == "size":
            if viewport(message) and viewport(message) != size:
                await self.page.set_viewport_size(viewport(message))
        elif kind in ("move", "down", "up", "wheel"):
            xy = point(message, size)
            button = message.get("button", 0)
            if not xy or type(button) is not int or button not in range(3):
                return
            await self.page.mouse.move(*xy)
            name = BUTTONS[button]
            if kind == "down" and name not in self.buttons:
                self.buttons.add(name)
                await self.page.mouse.down(button=name, click_count=2 if message.get("double") else 1)
            if kind == "up" and name in self.buttons:
                self.buttons.remove(name)
                await self.page.mouse.up(button=name, click_count=2 if message.get("double") else 1)
            if kind == "wheel" and all(numeric(message.get(k)) for k in ("dx", "dy")):
                await self.page.mouse.wheel(message["dx"], message["dy"])
        elif kind == "touch":
            points = message.get("points")
            if not isinstance(points, list) or len(points) > 5:
                return
            converted = []
            for item in points:
                if not isinstance(item, dict) or not (xy := point(item, size)):
                    return
                index = item.get("id")
                if type(index) is not int or not 0 <= index <= 2**31 - 1:
                    return
                converted.append({"x": xy[0], "y": xy[1], "id": index})
            event = "touchStart" if len(points) > self.touch_count else "touchMove"
            if not points or len(points) < self.touch_count:
                event = "touchEnd"
            if self.touch_count or points:
                await self.cdp.send("Input.dispatchTouchEvent", {"type": event, "touchPoints": converted})
            self.touch_count = len(points)
        elif kind in ("press", "release"):
            key = message.get("key")
            if not isinstance(key, str) or (key not in KEYS and not re.fullmatch("[ -~]", key)):
                return
            if kind == "press":
                self.keys.add(key)
                await self.page.keyboard.down(key)
            elif key in self.keys:
                self.keys.remove(key)
                await self.page.keyboard.up(key)
        elif kind == "text":
            text = message.get("text")
            if isinstance(text, str) and text.isprintable() and len(text) <= 128:
                await self.page.keyboard.insert_text(text)
        elif kind == "blur":
            for key in list(self.keys):
                await self.page.keyboard.up(key)
            self.keys.clear()
            for button in list(self.buttons):
                await self.page.mouse.up(button=button)
            self.buttons.clear()
            if self.touch_count:
                await self.cdp.send("Input.dispatchTouchEvent", {"type": "touchCancel", "touchPoints": []})
                self.touch_count = 0
