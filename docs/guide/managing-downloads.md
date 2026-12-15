# Running downloads

For managers and admins. [← Back to the guide](README.md)

Cinemask does what Sonarr and Radarr do: it follows ("monitors") movies and shows, searches your indexers for releases that fit a quality profile, sends them to your download client, and imports, renames and hardlinks the finished files into your library.

## Approving requests

![Requests waiting for approval](../screenshots/requests.webp)

**Requests** shows a badge when someone is waiting. For each one choose a quality profile and **Approve**, or **Decline** with a reason the requester will see. Approving monitors the title and starts a search straight away. The filter at the top switches between waiting, approved, declined and available requests.

## Monitored

![Monitored](../screenshots/monitored.webp)

Everything Cinemask follows, with a coloured bar under each poster: green for complete and still airing, blue for complete (ended, or a movie), red for missing and monitored, and yellow for missing but unmonitored. From here you can search everything missing in one go, filter by what has files, and open **Library import** to bring in folders that are already on disk.

## Missing

![Missing](../screenshots/missing.webp)

Episodes that have aired and movies that are out, with nothing on disk or on the media server. Each show lists how many episodes are missing and the latest one. **Search** looks for one title, and **Search all missing episodes** (or movies) does the lot.

## Downloads

![Downloads](../screenshots/downloads.webp)

- **Queue**: what's downloading now, with the total size, what's left, speed and time left. **Remove** stops a download, and **Blocklist and retry** bans that release and looks for another.
- **History**: what finished, was imported, or failed.
- **Import**: files sitting in the downloads folder that Cinemask couldn't match by itself. Pick the title and episodes and import them. Finished downloads for titles you monitor are swept up and imported every 10 minutes anyway.
- **Search indexers** searches every indexer for anything, and **Download from a link** takes a file, .torrent or magnet link and a folder to put it in.

## Notifications

![Notifications](../screenshots/notifications.webp)

The notification center gathers everything standing between you and a full season or a complete collection: failed or stalled downloads, searches that found nothing or only rejected releases, releases over the size limit, files waiting for review, seasons with gaps and collections missing a movie. Each comes with a quick fix, such as **Search again**, **Grab anyway**, **Raise limit for this show** or **Search missing**, or **Dismiss** it. A dismissed notice comes back if its problem changes.

### Shows that only exist in a lower quality

Some titles were never released in the quality their profile asks for, such as a 90s cartoon that only exists in 480p or on DVD. Their searches find releases but reject every one ("WEBDL-480p is not allowed by HD-1080p"). Cinemask notices this by itself: once three searches in a row, at least a day apart from the first, find nothing but releases below the profile, the title takes the best of those. Its profile stays as it is, so a better copy still replaces the file when one turns up (with **Upgrade files automatically** on). The notice says when this happens, and **Undo** turns it back.

To skip the wait, press **Take the best available** on the "Rejected" notice. Each title's **Size and more** dialog has the same choice under *When only lower qualities exist*, including **Never**, and **Settings → Media management → Take a lower quality after** sets how many searches it takes (0 turns it off).

## Broken files

A file that won't play, or that Cinemask couldn't read ("Couldn't be read: the file looks broken or incomplete" under the episode), can be replaced in one click. Press **Mark broken** next to the movie's file or the episode in its Seasons list. Cinemask blocklists that copy, downloads a different one, and the new copy replaces the broken file as soon as it's imported. Until then the episode shows as a problem in **Problems** (joining any report someone already made for it), and it's marked fixed when the new copy is in. Episodes with an open problem report say so in their row.

## Now playing

![Now playing](../screenshots/now-playing.webp)

Who's watching what on Plex, Jellyfin or Emby right now: the player, how far along they are, the quality, bandwidth and whether it's direct play or transcoding. **Stop** ends a stream with a message. Below are watch stats for the last 7, 30 or 90 days: plays per day, the most watched titles, people and players.

## Files

On a title's page, managers can **Rescan folder**, **Rename** files to your naming scheme, **Choose folder**, manage **Trailers**, **Fix match** if it's linked to the wrong title, or **Remove** files and seasons. Removed files go to a recycle bin first. Cinemask can only ever touch files inside the media folders set in Settings → Media management.
