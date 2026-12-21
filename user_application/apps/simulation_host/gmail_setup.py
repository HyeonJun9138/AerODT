"""Local Windows setup for AeroDT password recovery. Run with -m, outside the browser."""

import os
from pathlib import Path
import queue
import smtplib
import threading

from user_application.apps.simulation_host.local_gmail import connect_and_save, gmail_settings, settings_path


def _check(result, path, sender, secret):
    try:
        connect_and_save(path, sender, secret)
    except smtplib.SMTPAuthenticationError:
        result.put("Google 로그인이 거절됐습니다. 발신 주소와 앱 비밀번호를 확인하세요.")
    except (smtplib.SMTPException, TimeoutError, ConnectionError):
        result.put("Gmail 서버에 연결하지 못했습니다. 잠시 후 다시 시도하세요.")
    except (OSError, ValueError):
        result.put("보안 연결 또는 Windows 저장에 실패했습니다. 설정은 바뀌지 않았습니다.")
    else:
        result.put(None)


def setup_window(path):
    import tkinter as tk

    window = tk.Tk()
    window.withdraw()
    window.title("AeroDT  |  Gmail 발송 설정")
    window.resizable(False, False)
    window.configure(bg="#17242e")
    font = "Malgun Gothic"
    frame = tk.Frame(window, bg="#17242e", padx=28, pady=22)
    frame.pack(fill="both", expand=True)

    def label(text, size=10, color="#d4e4ed", weight="normal", margin=0):
        view = tk.Label(frame, text=text, fg=color, bg="#17242e", anchor="w",
                        justify="left", font=(font, size, weight))
        view.pack(fill="x", pady=(margin, 0))
        return view

    def field(title, password=False):
        label(title, weight="bold", margin=14)
        entry = tk.Entry(frame, name="password" if password else "sender", font=(font, 12), width=42,
                         show="●" if password else "", exportselection=False, relief="flat",
                         bg="#233846", insertbackground="white", fg="white", highlightthickness=1,
                         highlightbackground="#426074", highlightcolor="#50c8fc", disabledbackground="#233846")
        entry.pack(fill="x", ipady=7, pady=(6, 0))
        if password:
            for event in ("<<Copy>>", "<<Cut>>"):
                entry.bind(event, lambda _: "break")
        return entry

    label("AeroDT    /    비밀번호 찾기", 10, "#72d3ff", "bold")
    label("Gmail 발송 계정 연결", 17, "#f0f7fa", "bold", 6)
    label("Google에 로그인해 연결만 확인합니다. 메일은 보내지 않습니다.", margin=5)
    address = field("발송용 Gmail 주소")
    password = field("Google 앱 비밀번호", True)
    label("발급받은 16자리를 공백과 함께 붙여넣어도 됩니다.", 9, "#afc8d6", margin=6)
    note = label("이 PC의 Windows 계정으로 암호화해 저장합니다.", 10, "#afc8d6", margin=14)
    note.configure(wraplength=440)
    submit = tk.Button(frame, font=(font, 11, "bold"), fg="#082330", bg="#52c6f7",
                       activebackground="#91dcfd", activeforeground="#082330",
                       relief="flat", cursor="hand2", pady=8, text="연결 확인 후 저장")
    submit.pack(fill="x", pady=(14, 0))
    feedback = queue.Queue()

    def receive():
        try:
            error = feedback.get_nowait()
        except queue.Empty:
            window.after(120, receive)
            return
        submit.configure(state="normal")
        if error:
            for entry in (address, password):
                entry.configure(state="normal")
            password.focus_set()
            note.configure(text=error, fg="#ffc5a4")
        else:
            note.configure(text="Google 로그인 확인 및 저장 완료. 이 창을 닫아 주세요.", fg="#a9e3c0")
            submit.configure(text="완료", command=window.destroy)
            window.bind("<Return>", lambda _: window.destroy())

    def save(event=None):
        if submit["state"] == "disabled":
            return
        try:
            settings = gmail_settings(address.get(), password.get())
        except ValueError:
            note.configure(text="Gmail 주소와 앱 비밀번호 16자리를 확인하세요.", fg="#ffc5a4")
            return
        password.delete(0, "end")
        for entry in (address, password, submit):
            entry.configure(state="disabled")
        note.configure(text="Gmail 보안 연결을 확인하고 있습니다.", fg="#72d3ff")
        threading.Thread(target=_check, args=(feedback, path, settings["sender"], settings["password"]),
                         daemon=True).start()
        window.after(120, receive)

    if os.environ.get("AERODT_MAIL_FILE"):
        note.configure(text="기존 AERODT_MAIL_FILE 설정이 우선합니다. 기존 설정을 확인하세요.", fg="#ffc5a4")
        for entry in (address, password, submit):
            entry.configure(state="disabled")
    else:
        submit.configure(command=save)
        window.bind("<Return>", save)
    window.bind("<Escape>", lambda _: window.destroy())
    window.update_idletasks()
    left = max(0, (window.winfo_screenwidth() - window.winfo_reqwidth()) // 2)
    top = max(0, (window.winfo_screenheight() - window.winfo_reqheight()) // 2)
    window.geometry(f"+{left}+{top}")
    window.deiconify()
    window.lift()
    address.focus_set()
    return window


if __name__ == "__main__":
    if os.name != "nt":
        raise SystemExit("Use AERODT_MAIL_FILE on non-Windows hosts.")
    setup_window(settings_path(Path(__file__).resolve().parents[3])).mainloop()

