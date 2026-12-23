#!/usr/bin/env python3
"""Redline: game library, FPS history, GPU tuning, specs and updates in one window."""
import json, os, sys
from pathlib import Path

from PySide6.QtCore import QObject, QRunnable, QThreadPool, QTimer, QUrl, Signal, Slot
from PySide6.QtGui import QColor, QGuiApplication, QIcon
from PySide6.QtNetwork import QLocalServer, QLocalSocket
from PySide6.QtWebChannel import QWebChannel
from PySide6.QtWebEngineCore import QWebEnginePage, QWebEngineSettings
from PySide6.QtWebEngineWidgets import QWebEngineView
from PySide6.QtWidgets import QApplication, QMainWindow

import backend

HERE = Path(__file__).resolve().parent
KEY = f"redline-{os.getuid()}"


class Job(QRunnable):
    def __init__(self, bridge, rid, name, args):
        super().__init__()
        self.bridge, self.rid, self.name, self.args = bridge, rid, name, args

    def run(self):
        try:
            result = {"ok": backend.API[self.name](*json.loads(self.args))}
        except Exception as e:
            result = {"error": str(e) or type(e).__name__}
        try:
            self.bridge.reply.emit(self.rid, json.dumps(result))
        except RuntimeError:
            pass    # window closed while the job was running


class Bridge(QObject):
    reply = Signal(int, str)

    @Slot(int, str, str)
    def call(self, rid, name, args):
        QThreadPool.globalInstance().start(Job(self, rid, name, args))

    @Slot(str)
    def copy(self, text):
        QGuiApplication.clipboard().setText(text)

    @Slot(result=str)
    def screens(self):
        return json.dumps([{"name": s.name(), "w": round(s.size().width() * s.devicePixelRatio()),
                            "h": round(s.size().height() * s.devicePixelRatio()), "hz": round(s.refreshRate())}
                           for s in QGuiApplication.screens()])


class Page(QWebEnginePage):
    def acceptNavigationRequest(self, url, kind, main):
        return url.isLocalFile() and Path(url.toLocalFile()).parent == HERE / "web"

    def javaScriptConsoleMessage(self, level, message, line, source):
        print(f"redline js: {message} ({Path(source).name}:{line})", file=sys.stderr)


class Window(QMainWindow):
    def __init__(self):
        super().__init__()
        self.setWindowTitle("Redline")
        self.resize(1320, 840)
        self.setMinimumSize(940, 620)
        self.view = QWebEngineView()
        self.page = Page(self.view)
        self.page.setBackgroundColor(QColor("#111113"))
        self.page.settings().setAttribute(QWebEngineSettings.WebAttribute.LocalContentCanAccessRemoteUrls, False)
        self.view.setPage(self.page)
        self.view.setContextMenuPolicy(self.view.contextMenuPolicy().NoContextMenu)
        self.bridge, self.channel = Bridge(), QWebChannel()
        self.channel.registerObject("bridge", self.bridge)
        self.page.setWebChannel(self.channel)
        self.view.load(QUrl.fromLocalFile(str(HERE / "web/index.html")))
        self.setCentralWidget(self.view)

    def closeEvent(self, event):
        self.view.setPage(None)
        self.page.deleteLater()
        super().closeEvent(event)


def main():
    app = QApplication(sys.argv)
    app.setApplicationName("Redline")
    app.setDesktopFileName("redline")
    app.setWindowIcon(QIcon(str(HERE / "web/icon.svg")))
    other = QLocalSocket()
    other.connectToServer(KEY)
    if other.waitForConnected(300):     # already open: bring that window forward instead
        other.write(b"show")
        other.waitForBytesWritten(300)
        return 0
    QLocalServer.removeServer(KEY)
    server = QLocalServer()
    server.listen(KEY)
    win = Window()

    def show():
        win.showNormal() if win.isMinimized() else win.show()
        win.raise_()
        win.activateWindow()
    server.newConnection.connect(lambda: (server.nextPendingConnection().close(), show()))
    show()
    if "--shots" in sys.argv:
        shots(win, Path(sys.argv[sys.argv.index("--shots") + 1]))
    return app.exec()


def shots(win, folder):
    """Development aid: walk through every page and save a picture of each."""
    steps = [s for s in (HERE / "web/shots.txt").read_text().splitlines() if s.strip()]

    def step(i=0):
        if i == len(steps):
            return win.close()
        name, js = steps[i].split("|", 1)
        win.page.runJavaScript(js)
        QTimer.singleShot(1900, lambda: (win.view.grab().save(str(folder / f"{name}.png")), step(i + 1)))
    QTimer.singleShot(5000, step)


if __name__ == "__main__":
    sys.exit(main())
