// The system tools the viewer shells out to, one set per platform, chosen once.
// Each entry is a shell snippet run as `sh -c SNIPPET name ARGS...` with the
// argument in "$1" (copy reads the text from "$1" too). `imageSize` prints two
// lines, `pixelWidth: W` and `pixelHeight: H`, whatever the tool.
import { window, settings } from "herdr";

const macos = {
  name: "macos",
  copy: 'printf %s "$1" | LANG=en_US.UTF-8 pbcopy',
  open: 'open "$1"',                                         // a web or mail link
  reveal: 'open -R "$1"', revealName: "Finder",              // a local non-markdown file
  play: 'open -a "QuickTime Player" "$1"', playerName: "QuickTime Player",
  imageSize: 'sips -g pixelWidth -g pixelHeight "$1"',
};

// Wayland and X11 differ in the clipboard tool only. The session decides, not the OS,
// and only the shell sees it, so the snippet asks there.
const linux = {
  name: "linux",
  copy: 'printf %s "$1" | if [ -n "$WAYLAND_DISPLAY" ]; then wl-copy; else xclip -selection clipboard; fi',
  open: 'xdg-open "$1"',
  reveal: 'xdg-open "$(dirname "$1")"', revealName: "your file manager",
  play: 'xdg-open "$1"', playerName: "your video player",
  imageSize: 'identify -format "pixelWidth: %w\\npixelHeight: %h\\n" "$1[0]"',
};

// Herdr on Windows runs the mod's shell inside WSL: Linux tools for files, Windows ones to show things.
const wsl = {
  name: "wsl",
  copy: 'printf %s "$1" | clip.exe',
  open: 'explorer.exe "$1"',
  reveal: 'explorer.exe "$(wslpath -w "$(dirname "$1")")"', revealName: "Explorer",
  play: 'explorer.exe "$(wslpath -w "$1")"', playerName: "your video player",
  imageSize: linux.imageSize,
};

let picked = null;
// `window()` is null during `herdr-app check`; the author's platform is the default then.
export function tools() {
  if (picked) return picked;
  const platform = window()?.platform ?? "macos";
  picked = platform === "linux" ? linux : platform === "windows" && settings().wsl ? wsl : macos;
  return picked;
}
