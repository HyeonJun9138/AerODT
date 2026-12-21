"""Negotiate the camera transport before Uvicorn accepts the WebSocket upgrade."""

from uvicorn.protocols.websockets.websockets_sansio_impl import WebSocketsSansIOProtocol


class CameraWebSocketProtocol(WebSocketsSansIOProtocol):
    def handle_connect(self, event):
        path = event.path.partition("?")[0]
        if path == "/ws/display" or path.startswith("/api/v1/drone/reality-view/"):
            # Camera pictures are already compressed. Deflating them blocks the same event
            # loop that hands the next exposure to the flight and receiver.
            self.conn.available_extensions = [
                factory for factory in (self.conn.available_extensions or ()) if factory.name != "permessage-deflate"
            ]
        super().handle_connect(event)
