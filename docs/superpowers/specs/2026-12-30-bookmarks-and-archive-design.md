# DriveWay — Phase 2: Bookmarks, Trip Notes & Off-SD-Card Archive

**Date:** 2026-12-30  
**Status:** Implementing

## Goals
1. Let users rename trips, write trip notes, and drop timestamped timeline bookmarks (`B` hotkey or Timeline button).
2. Let users archive any trip off the SD card into a standalone folder that DriveWay can reopen via **Open Folder** before loop-recording overwrites it.

## Persistence Schema
File: `%APPDATA%\ddpai-drive-world\library.json` (atomic write via `.tmp` + rename).

Key invariant: all metadata is keyed by `trip.startLocalIso` (immutable across SD card loop-overwrites and archived copies), never by volatile `trip.id` (`trip-0`, `trip-1`).

```json
{
  "tripNames": { "2026-12-28T18:41:00": "Evening Toll Drive" },
  "tripNotes": { "2026-12-28T18:41:00": "Heavy rain past exit 12" },
  "bookmarks": [
    {
      "id": "uuid",
      "tripKey": "2026-12-28T18:41:00",
      "tSec": 420.5,
      "label": "Toll gate queue",
      "createdAtIso": "2026-12-30T07:35:00Z"
    }
  ]
}
```

## Archive Folder Layout
Destination: `<dest_dir>/DriveWay_Trip{N}_{YYYYMMDD_HHMM}[_{sanitized_name}]/` (suffixed `_2`, `_3` if already exists).

Contents preserve DDPAI `DCIM` structure so `indexer::index_dcim` reopens it directly:
- `200video/front/*.mp4`
- `200video/rear/*.mp4` (when present)
- `201photo/front/*.jpg` and `201photo/rear/*.jpg` (when present)
- `203gps/*.gpx` (loose matches + extracted matching entries from `203gps/tar/*.{tar,git}`)
- `route.gpx` (combined GPX 1.1 track when GPS samples exist)

## UI Entry Points
- **TimelineBar:** Sky-blue bookmark markers with hover tooltips + `Bookmark` button & inline popover (`B` hotkey).
- **TripsDrawer:** Custom trip name, note preview, and bookmark count badge in `Trips` tab; new `Bookmarks` tab with jump + delete.
- **HeaderBar:** Shows custom trip name when set (muted `Trip N` secondary badge).
- **DashboardView:** Custom name on map pill & trip cards, note preview, bookmark count badge, `Note` modal, `Archive` folder-picker action, and dismissible status banner.
