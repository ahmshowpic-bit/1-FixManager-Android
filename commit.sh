#!/bin/sh
set -e
cd /tmp/fm
git add -A
git -c user.email=agent@instinct.local -c user.name="Instinct agent" commit -q -F - <<'MSG'
photos: name the file by the device's own number, not the row id

136 proved the cause from his toast: the name was p-42117000000000011-1798139732120-0.jpg. That first part is
repairs.id, and on this install ids are allocated from a per-device block (core/database/idRange.ts) whose base is
4.2117e16 - above Number.MAX_SAFE_INTEGER (9.007e15) - so an id is 17 digits and is exact only as text. The server's
PHOTO_NAME allows 1-9 digits, so every photo was refused; and the value is unsafe to coerce: Number("42117000000000011")
is 42117000000000012.

A row id is therefore not usable in a name at all. The device's own number is: MB-0196 -> c196, exact, short, unique per
device, and the number he reads on the sticker.

- photoIndex.ts: names are p-c<device number>-<clock>-<slot>.jpg, valid by construction (clock normalised to 13 digits,
  anything non-numeric dropped). photoTargetOf() returns the device number for a new name and the row id AS TEXT for an
  old one, so every file already on a phone still parses and still belongs to the same device.
- backend photos.ts: PHOTO_NAME accepts both shapes; new GET/POST /repairs/by-number/:number/photos resolve the repair
  from code_number (small and exact) instead of the id; the id routes stay for old files.
- repairs api, devicePhotos and the device sheet: save and read both go by the device number, so no id travels in a URL
  or a file name any more.
- Proof: 41 assertions including his exact case (id 42117000000000011, clock 1798139732120): the name no longer contains
  the id, the old refused shape still parses as text, and the round trip ends at the row the sheet reads.
MSG
git rev-parse --short HEAD
