import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startCapture } from "../src/capture.js";
import { stopAllChildren } from "../src/children.js";

// Every finished segment holds this much video, more than its wall-clock span:
// a real ffmpeg is still writing frames when it is told to stop.
const SEGMENT_VIDEO_SEC = 3.5;

describe.skipIf(process.platform === "win32")("maxSeconds across pause and resume", () => {
  let dir: string;
  let env: NodeJS.ProcessEnv;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "clipy-capture-pause-"));
    // Records until it reads "q", or, once reach-limit exists, stops by itself
    // as if it reached its -t. Logs the -t of every recording it starts.
    writeFileSync(join(dir, "ffmpeg"), `#!/bin/sh
case " $* " in
  *" -encoders "*) echo ' V..... libx264 fixture encoder' ;;
  *" -list_devices "*)
    printf '%s\\n' '[AVFoundation indev @ 0x1] AVFoundation video devices:' '[AVFoundation indev @ 0x1] [0] Capture screen 0' '[AVFoundation indev @ 0x1] AVFoundation audio devices:' >&2
    exit 1 ;;
  *" -f concat "*) for arg do out=$arg; done; printf joined > "$out" ;;
  *" -movflags "*)
    limit=; prev=
    for arg do [ "$prev" = -t ] && limit=$arg; prev=$arg; out=$arg; done
    echo "$limit" >> '${join(dir, "limits")}'
    echo 'Press [q] to stop' >&2
    if [ -e '${join(dir, "reach-limit")}' ]; then /bin/sleep 0.2; else read -r command; fi
    printf video > "$out" ;;
esac
`, { mode: 0o755 });
    writeFileSync(join(dir, "ffprobe"), `#!/bin/sh
echo '{"format":{"duration":"${SEGMENT_VIDEO_SEC}"},"streams":[{"codec_type":"video","codec_name":"h264","width":640,"height":480}]}'
`, { mode: 0o755 });
    const helper = `#!/bin/sh
printf '%s\\n' 'S {"width":640,"height":480}'
exec "$CLIPY_TEST_NODE" -e 'console.log("P 123 0 0 0"); setInterval(() => {}, 1000)'
`;
    writeFileSync(join(dir, process.platform === "darwin" ? "osascript" : "python3"), helper, { mode: 0o755 });
    env = { PATH: dir, CLIPY_FFMPEG: join(dir, "ffmpeg"), CLIPY_TEST_NODE: process.execPath };
  });

  afterEach(() => {
    stopAllChildren();
    rmSync(dir, { recursive: true, force: true });
  });

  it("gives a resumed segment what is left of the limit in video time, and does not call reaching it an early stop", async () => {
    const session = await startCapture({ outPath: join(dir, "take.mp4"), maxSeconds: 10, xDisplay: ":99" }, { env });
    await session.pause();
    await session.resume();
    await session.pause();
    writeFileSync(join(dir, "reach-limit"), "");
    await session.resume();
    await session.ended;
    const result = await session.stop();

    const limits = readFileSync(join(dir, "limits"), "utf8").trim().split("\n").map(Number);
    expect(limits).toEqual([10, 10 - SEGMENT_VIDEO_SEC, 10 - 2 * SEGMENT_VIDEO_SEC]);
    expect(result.warnings.filter((w) => w.includes("stopped early"))).toEqual([]);
  }, 20_000);
});
