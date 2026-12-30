// The licence texts of everything bundled with the app, gathered into one file. Used for the
// installer (Licences.txt) and for the copy that goes on a web host (app/vendor/licences.txt).
import fs from 'node:fs';
import path from 'node:path';

const mit = (holder) =>
  `MIT License\n\nCopyright (c) ${holder}\n\nPermission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:\n\nThe above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.\n\nTHE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`;

/**
 * @param {object} o
 * @param {string} o.root     the project folder (its node_modules holds the licence files)
 * @param {string} o.version  the version of the app
 * @param {(folder: string) => string} o.where  how to name a folder of the app/vendor kind
 * @param {string|null} [o.node]  the Node.js version carried along (the installer); leave out for a web host
 */
export function licences({ root, version, where, node = null }) {
  const part = (title, body) => `${'='.repeat(78)}\n${title}\n${'='.repeat(78)}\n\n${body.trim()}\n\n`;
  const read = (pkg) => fs.readFileSync(path.join(root, 'node_modules', pkg, 'LICENSE'), 'utf8');
  return (
    `Echo frame labeller ${version} includes the software and fonts below, each under its own licence.\n\n` +
    (node
      ? part(
          `Node.js ${node} (${where('runtime/node.exe')})`,
          `${mit('Node.js contributors. All rights reserved.')}\n\nNode.js itself contains other open-source parts (V8, libuv, OpenSSL, ICU and more). Their licences are in the LICENSE file of the Node.js source: https://github.com/nodejs/node/blob/NODE_VERSION/LICENSE`.replaceAll('NODE_VERSION', node),
        )
      : '') +
    part(
      `FFmpeg, built for the browser as @ffmpeg/core 0.12.10 (${where('app/vendor/ffmpeg-core')})`,
      'This build of FFmpeg includes x264 and is licensed under the GNU General Public License, version 2 or later: https://www.gnu.org/licenses/old-licenses/gpl-2.0.html\n\nIts source code and build scripts: https://github.com/ffmpegwasm/ffmpeg.wasm (FFmpeg: https://ffmpeg.org, x264: https://www.videolan.org/developers/x264.html)',
    ) +
    part(`@ffmpeg/ffmpeg 0.12.15 (${where('app/vendor/ffmpeg')})`, mit('2019 Jerome Wu')) +
    part(`MP4Box.js 0.5.2 (${where('app/vendor/mp4box')})`, read('mp4box')) +
    part(`fflate 0.8.2 (${where('app/vendor/fflate')})`, read('fflate')) +
    part(`IBM Plex Sans (${where('app/vendor/fonts')})`, read('@fontsource/ibm-plex-sans'))
  );
}
