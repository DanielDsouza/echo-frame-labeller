# Echo frame labeller

Open a short cardiac echo clip, stop on the exact frame you want, mark it with arrows and
text, and download the labelled picture. The clip, or a trimmed part of it, can also be
saved as an MP4 video, with or without its labels. Several clips and pictures can be put
side by side on one canvas, where they play together and are labelled and saved as one
picture or one video.

It runs in your browser from this folder. Clips are read on this computer and are never
uploaded: the page is blocked from contacting any other address.

It is also online, with nothing to install, at
<https://danieldsouza.github.io/echo-frame-labeller/>. The same holds there: clips are read
on your own computer and are never uploaded.

## Start it

Double-click **`start.bat`**. A small window opens and stays open while you work, and the
app opens in your browser at <http://localhost:5180/>. Close that window to stop.

It needs [Node.js](https://nodejs.org) (already on this PC). The first run on a new
computer fetches the app's libraries once, which needs internet; after that it works offline.

Use Chrome or Edge.

## Install it on another laptop

The `dist` folder holds an installer that carries everything, so the other laptop needs
neither Node.js nor internet:

- **`EchoFrameLabeller-Setup-1.5.1.exe`**: copy this one file across (USB stick, shared
  drive, cloud folder) and double-click it. Choose Yes, wait a few seconds, and the app
  opens in the browser.
- **`EchoFrameLabeller-1.5.1-manual-install.zip`**: the same thing for a laptop that
  refuses the `.exe`. Extract the zip, then double-click **Install** inside.

What to expect on the other laptop:

- It needs Windows 10 or 11 (64-bit) and Edge or Chrome. If the usual browser there is
  something else, the app opens in Edge by itself.
- No administrator password is asked for. It installs for the person signed in, into
  `%LOCALAPPDATA%\Programs\EchoFrameLabeller`, and adds "Echo frame labeller" to the
  Start menu and the desktop.
- The installer is not signed by a software publisher, so if it arrived by download or
  email Windows may show "Windows protected your PC". Choose **More info**, then **Run
  anyway**. A copy brought on a USB stick normally does not get this message. If Windows
  blocks the `.exe` outright (Smart App Control), use the zip.
- Opening the app starts a small helper in the background, with no window. It listens
  only on that laptop and keeps running until the person signs out or restarts.
- Running the installer again replaces every file, which is also how to repair or
  update it. To remove it: Windows Settings, Apps, Installed apps.

To rebuild the installer after changing the app, run `npm run installer` in this folder
(it takes two or three minutes). It packs the app and this PC's own `node.exe` using a
tool that is part of Windows, so nothing is downloaded. The file names carry the version
from `package.json`, and older builds are removed from `dist` so only the newest is there.

## Put it on the web (GitHub Pages)

The app is plain files that do all their work in the browser, so it can also be opened
from a web address with nothing to install. Clips are still read on the computer of the
person using it and are never uploaded: there is no server behind the page to upload to.

What differs from the copy on your own PC:

- **It needs internet to load.** The built-in converter for unusual kinds of clip is a
  32 MB download the first time it is used.
- **The address is public.** Anyone who has it can use the app. They cannot see anyone
  else's clips or labels, because nothing is stored.
- **The security rule travels inside the pages.** The local server sends the rule that
  stops the page contacting any other address; GitHub Pages cannot send it, so both pages
  carry it in a tag at the top. The converter is started in a way that puts it under the
  same rule. The first line of the self-test tries to reach another address, from the
  page and from the converter, and passes only if the browser refuses.
- **Whoever can change the repository can change the app.** Use two-step sign-in on the
  GitHub account. A copy installed on a PC stays as it is until someone reinstalls it.

How it is published: `.github/workflows/pages.yml` runs on every push to the `main`
branch. It fetches the libraries, makes the sample clip, runs `npm run check-site`, and
publishes the `app` folder. The check stops the publishing if a file is missing, if the
two pages do not carry the rule, or if their rule differs from the one in `server.mjs`.

To set it up once:

1. Put this folder in a GitHub repository. On GitHub's free plan the repository has to be
   public for Pages to work, so the code can be read by anyone.
2. In the repository on github.com: **Settings**, **Pages**, and under "Build and
   deployment" choose **GitHub Actions** as the source.
3. Push to `main`. A few minutes later the app is at
   `https://<your-name>.github.io/<repository>/`, and the self-test at
   `.../selftest.html`. Run the self-test there once.

After that, every push to `main` updates the site; visitors get the new version within
about ten minutes. `node_modules`, `app/vendor`, `app/samples` and `dist` are left out
of the repository (see `.gitignore`); the installer in `dist` can be attached to a
GitHub release if other people should be able to download it.

## Use it

1. **Open clips or pictures**: the button at the top right, or drop files anywhere on the
   window. You can open several; they are listed on the right and each keeps its own
   labels. A picture (PNG, JPEG and the like) opens as a single frame: it can be labelled
   and downloaded like any frame, and put on a canvas beside videos (see below).
2. **Find the frame**: play with the button or `Space`. Step one frame with `←` `→`
   (hold `Shift` for ten). Drag on the frame ruler to move quickly. The big number is the
   frame on screen.
3. **Label it**
   - **Arrow**: drag from where the tail should start to the thing you are pointing at.
     Or click once for the tail and click again for the point.
   - **Text**: choose Text, click on the picture, type, press `Enter`.
   - **Select**: click a label to move it, drag an arrow's ends, or double-click text to
     change it. `Delete` removes it. `Ctrl+Z` undoes.
   - Colour and size (S, M, L) apply to new labels, or to the selected one.
   - **Background fill** is the area behind a text label. Untick it to remove the fill
     (the letters then get a thin edge so they stay readable). While it is ticked, the
     colour chip beside it sets the fill colour and the **Transparency** slider sets how
     see-through it is: 0% is solid, 100% is invisible. Black is among the label colours
     for text on a light fill.
4. **Download**: "Download this frame" (`Ctrl+S`) saves a PNG at the clip's full size with
   the labels drawn in, named like `clipname_frame037.png`. Every labelled frame is listed
   on the right, where you can download one, or all of them as a zip.

5. **Trim** (if you want only part of the clip): the bar along the top of the frame ruler
   has a handle at each end. Drag the left handle to where the part you want begins and
   the right handle to where it ends; the picture shows the frame at the cut while you
   drag. Or go to a frame and press **Start here** (`I`) or **End here** (`O`), which is
   exact to the frame. The frames outside the kept part turn faint. From then on Play goes
   through the kept part only, and Save as MP4 saves only that part. Stepping and the
   ruler still reach every frame. The **✕** beside Trim brings back the whole clip. Each
   clip and each canvas has its own trim; it is not part of Undo.

6. **Save as MP4**: saves the clip, or its trimmed part, as one MP4 video (H.264), which
   plays in PowerPoint, on phones and in browsers. In the box that opens you can choose to
   - include the labels. A label belongs to one frame, which goes by in a fraction of a
     second, so the video can pause on each labelled frame (1 to 5 seconds) to give time
     to read it;
   - slow the video to half or quarter speed.

   The box says which frames will be saved and how long the video will be before you
   save. A trimmed video gets the frame numbers in its name, like
   `clipname_frames12-48.mp4`. Any clip that opens can be saved this way, so it also works
   for turning an AVI into an MP4. A single picture has nothing to play, so it is saved
   with "Download this frame" instead.

### Several videos and pictures side by side (a canvas)

A canvas is one picture that holds several clips, each in its own rectangle. It is listed
on the right like any clip ("Canvas 1"), plays all its videos together, and is labelled,
trimmed, downloaded and saved as MP4 exactly as a single clip is.

Pictures go on a canvas the same way as videos, and are moved, resized, brought to the
front and removed the same way. A picture stays the same on every frame and does not
change how fast or how long the canvas plays; a canvas of pictures only is a single frame.
See-through parts of a PNG show what is behind it, so a logo or a drawing with a clear
background can sit on top of a video.

- **Put videos and pictures on it**: drag one from the list onto the big picture area,
  or press the **+** beside it. If a single clip is open, this makes a canvas holding that clip
  and the new one side by side. If a canvas is open, the clip is added to it, at the spot
  where you drop it. Files dropped from a folder onto an open canvas go straight onto it.
  The same clip can be put on a canvas more than once.
- **Move a video**: with **Select**, drag it. It clicks into line with the canvas edges and
  the other videos; hold `Alt` to place it freely. A video pushed partly over the edge is
  cut off there, which is a way to crop it.
- **Resize a video**: click it, then drag one of its four corners. The opposite corner
  stays put and the video keeps its proportions.
- **Arrange in a grid** puts the videos back in neat rows, as large as the canvas allows.
- **Canvas** sets the shape of the whole picture (wide 16:9, standard 4:3 or square), which
  is also the size of what you download. **Fit canvas to contents** cuts the canvas down to
  the videos, pictures and labels, so there is no empty black around them.
- **Bring to front** shows the selected video on top where videos overlap. **Remove from
  canvas** (or `Delete`) takes it off the canvas; the clip stays in the list.
- **A slider for each video**: under the frame ruler, every video on the canvas has its
  own slider, with its name and "12 of 40" (pictures have none). Dragging the dot changes
  the frame of that video only; the arrows beside it move that video one frame at a time.
  Use it to line the videos up, for example on the same moment of the heartbeat, or to
  show a different moment in each. The ruler above still moves all the videos together,
  and when you play, they carry on from where you set them. A video that reaches its last
  frame goes round to its first.
- **Trim one video**: each video's slider has a handle at either end. Drag a handle in to
  keep only the part of that video between the two handles; while you drag, the video
  shows the frame where the cut is. The video then plays only that part, and starts it
  again when it runs out. The **✕** at the end of the row brings back the whole video.
  This is separate from the trim bar on the frame ruler, which cuts the whole canvas: use
  the video's own handles to choose which heartbeat of each video is shown, and the trim
  bar to choose what goes into the MP4.
- `Ctrl+Z` undoes each of these, one step at a time.

Labels on a canvas stay with the video they are on: move or resize that video and its
labels go with it (an arrow belongs to the video its tip is on). They also stay on the
picture they were put on. When you trim a video, or give it another frame with its slider,
that picture is shown on a different frame of the canvas, and the label moves to that
frame; a short message says where it went, and the list of labelled frames shows it. A
label whose picture has been trimmed away stays as close as it can; `Ctrl+Z` brings the
picture and the label back.

Timing: the canvas plays at the speed of its fastest video and lasts as long as the
longest part that is kept of any video. A video with a shorter part starts that part again
while the others carry on. Each video starts at the first frame it keeps until you move
its slider; the app does not line videos up by heartbeat by itself.

Labels live only in the open page, and so do canvases. Download before closing it; the
browser warns you if labelled frames have not been downloaded.

Anything burned into the clip, such as a patient name in the banner, is part of the
picture and will be in the download.

## Which clips work

| Kind of file | How it is read |
| --- | --- |
| AVI with Motion-JPEG or uncompressed video | directly, straight away |
| MP4 and MOV (H.264; H.265 where the PC supports it) | directly, straight away |
| Other AVI encodings, WMV, WebM, MPEG and the like | converted on this computer first (a few seconds) |
| Pictures: PNG, JPEG, WebP, GIF, BMP, AVIF | directly, as a single frame (a GIF shows its first picture) |
| HEIC photos from an iPhone, and TIFF | not shown by the browser: save as JPEG or PNG first |
| DICOM | not yet: export as AVI or MP4 first |

A picture larger than 4096 pixels on its longer side, such as a full-size phone photo, is
made smaller to that size when it is opened; the top bar says so.

The top bar shows how the current clip was read. Converted clips pass through a
high-quality JPEG step, so they are very slightly less sharp than the original; clips read
directly are shown exactly as stored.

## If something stops working

- Open <http://localhost:5180/selftest.html> and run the self-test (the start screen has
  a link to it). It first checks that the browser stops the app contacting any other
  address. It then builds a test clip
  in each format and checks that every frame number brings up exactly the right picture,
  so it shows which kind of clip is failing in this browser. It also saves a clip as MP4,
  whole and trimmed, and reads the saved file back three different ways; opens a picture;
  and checks a canvas: that each video shows the right frame, that a picture stays the
  same beside a playing video, that a video's own slider changes that video only, that
  each video can be trimmed on its own, that labels follow their video and stay on their
  picture, and that the canvas saves as MP4 with only the kept parts in it.
- Saving as MP4 normally uses the browser's own video encoder and takes about a second.
  If that encoder is missing or fails, the app switches by itself to its built-in
  converter, which gives the same result but takes several times longer than the clip
  lasts; the progress line says when this is happening.
- If a clip will not open, the message has a "Details" line with the technical reason.
- If the libraries are damaged or missing, delete the `app/vendor` folder and run
  `start.bat` again; it fetches them afresh.
- If port 5180 is taken by another program, the app moves to the next free port and prints
  the address in its window.
- An installed copy that will not open shows a page saying what to try. Its start-up log is
  `logs\server.log` in the install folder, and the installer's own log is
  `%TEMP%\EchoFrameLabeller-setup.log`.

## What is in the folder

```
start.bat            double-click to run
server.mjs           the small local web server (this computer only)
launch.mjs           what the installed shortcuts run: starts the server with no window
installer/           setup.mjs (installs, repairs, removes), Install.cmd, the icon
dist/                the built installer: the Setup .exe and the zip
app/                 the app itself: plain HTML, CSS and JavaScript, no build step
  js/sources/        clip readers: avi.js, mp4.js, convert.js (the fallback converter),
                     picture.js (a picture as a clip of one frame);
                     board.js is a canvas of several videos, which the rest treats as a clip
  js/player.js       playback and exact frame stepping; Play keeps to the trimmed part
  js/ruler.js        the frame ruler, with the trim bar and its two handles along the top
  js/clipbar.js      the slider of one video on a canvas: its frame, and its own trim handles
  js/stage.js        drawing and editing labels on the picture; moving and resizing the
                     videos on a canvas
  js/annotations.js  what labels are and how they are drawn
  js/canvas-labels.js keeps the labels of a canvas on the videos, and the pictures, they point at
  js/export.js       PNG and zip downloads
  js/video-export.js saving a clip as MP4 (frames, labels, pauses, the two encoders)
  js/mp4writer.js    writes the MP4 file around the encoded video
  js/dev/            the self-test and the made-up test clips
  samples/           the synthetic sample clip (not a real scan)
  vendor/            bundled libraries, copied from node_modules by scripts/vendor.mjs
scripts/             vendor.mjs (copies libraries), make-sample.mjs (rebuilds the sample),
                     build-installer.mjs (builds dist/), make-icon.mjs (draws the icon),
                     check-site.mjs (is app/ ready for a web host?), licences.mjs
.github/workflows/   pages.yml publishes app/ to GitHub Pages on every push to main
```

Bundled libraries: ffmpeg.wasm (the converter), mp4box.js (reads MP4 structure), fflate
(zip files), IBM Plex Sans (typeface). The installer also carries Node.js, which runs the
app. The ffmpeg.wasm core is licensed under the GPL, which matters only if you pass the app
on to others; the installer puts every licence text in `Licences.txt` in the install folder,
and a copy on the web has them in `vendor/licences.txt`, linked from the start screen.

Not for diagnosis: this is a tool for making labelled pictures for teaching, notes and
presentations.
