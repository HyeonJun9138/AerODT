"""The page a visitor sees while the server is being updated: whole in one answer, and it looks like the start."""
import json
import threading
import urllib.error
import urllib.request

from server.simulation_host import maintenance


def _asked(address, path):
    try:
        with urllib.request.urlopen(address + path, timeout=5) as answer:
            return answer.status, answer.headers, answer.read().decode("utf-8")
    except urllib.error.HTTPError as answer:
        return answer.code, answer.headers, answer.read().decode("utf-8")


def _served(work):
    listener = maintenance._Listener(("127.0.0.1", 0), maintenance._handler())
    threading.Thread(target=listener.serve_forever, daemon=True).start()
    try:
        work(f"http://127.0.0.1:{listener.server_address[1]}")
    finally:
        listener.shutdown()
        listener.server_close()


def test_the_update_page_is_whole_in_one_answer():
    def work(address):
        code, headers, page = _asked(address, "/uam/anything")
        assert code == 503 and headers["Retry-After"] == "3" and "no-store" in headers["Cache-Control"]
        assert "img-src data:" in headers["Content-Security-Policy"]
        assert "{{" not in page and "url(./" not in page, "nothing else can be asked for while it is shown"
        assert page.count('src="data:image/webp;base64,') == 3 and 'data-scene="seoul"' in page
        assert "서버 업데이트 중" in page and "/healthz" in page
        assert len(page) < 900_000
        code, _, health = _asked(address, "/healthz")
        assert code == 503 and json.loads(health)["maintenance"] is True
    _served(work)


def test_the_update_page_opens_without_its_pictures(monkeypatch):
    """Files are being replaced while it stands: a missing picture must not take the page away."""
    monkeypatch.setattr(maintenance, "PICTURES", {name: "shell/scenes/gone.webp" for name in maintenance.PICTURES})

    def work(address):
        code, _, page = _asked(address, "/")
        assert code == 503 and "{{" not in page and "서버 업데이트 중" in page
    _served(work)


def test_a_standby_hands_over_to_a_newer_form_of_itself_while_the_server_stands(monkeypatch, tmp_path):
    stop, answers = threading.Event(), []
    with maintenance._claim(tmp_path, 8766, "primary") as held:
        assert held
        waiting = threading.Thread(target=lambda: answers.append(maintenance.serve(tmp_path, 8766, stop)))
        waiting.start()
        waiting.join(.6)
        assert waiting.is_alive(), "the same form goes on waiting"
        monkeypatch.setattr(maintenance, "LOADED", 0)
        waiting.join(5)
        stop.set()
    assert answers == [True]
