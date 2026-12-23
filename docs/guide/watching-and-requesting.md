# Watching and requesting

For everyone. [← Back to the guide](README.md)

## Home

![Home](../screenshots/home.webp)

Home greets you with what's trending, then rows of what was just added to Plex or Jellyfin, what's airing next, family favorites and "Because you liked…" picks. **Customize** chooses which rows you see and in what order. Every poster shows whether the title is already on the server.

Use the search bar at the top from any page. It searches your library first and TMDB for everything else, and it forgives small typos.

## Discover

![Discover](../screenshots/discover.webp)

Discover browses everything on TMDB, not just what you have. Filter by genre, year, rating, original language (it starts on your Account choice; pick **Any language** to see the rest), the channel or studio that made it, or the streaming service it's on. Titles not on the server get a quick **Download** (managers) or request button. **Save as list** keeps a search as a list you can come back to, or have downloaded automatically.

## For you

![For you](../screenshots/for-you.webp)

**For you** in the sidebar recommends movies and shows from what you already love. Start from **My favorites** (titles you rated four or five stars, plus your watchlist), **Titles I pick** (search for up to 12 favorites; they're remembered on that device) or **A list**, such as a Letterboxd import or a saved Discover search. Titles that several of your favorites point to come first, and each card says which favorites it's **Because you like**. Switch between movies, shows or both, and tick **Hide what's already on the server** to see only new finds. **More like this** on any title's page starts from that one title.

When an admin has turned on Buster (Settings → Assistant), **Ask Buster for picks** hands the same starting point to the AI. You can add a line about what you're in the mood for, such as "something short and funny, nothing scary". Buster picks titles and gives a reason for each, and every pick is checked against TMDB, so you only see real titles. Your age limit and language setting still apply.

## A title's page

![A movie page](../screenshots/movie.webp)

Click any poster to open its page: the overview, age rating, release dates (in theaters and streaming), cast, family ratings and whether it's on the server and in what quality. If it's not there, **Request** it. If it streams on a service you have, the page says so. **Plan a movie night** starts a night around this film, and **Report a problem** tells the managers about a bad file or wrong subtitles.

Managers see more buttons here: the quality profile, **Search now**, **Upgrade**, **Manual search**, **Unmonitor**, **Size and more**, **Change poster** and **Edit details**, which lets you write your own summary and set a backdrop. Titles with no TMDB match, such as YouTube channels on Plex, open a simpler page where **Edit details** sets the summary, poster and backdrop too. What you write there stays through metadata refreshes and library syncs.

A show's page adds each season and episode, with what's on the server, what's missing and when the next episode airs.

![A show page](../screenshots/show.webp)

## Requests

![My requests](../screenshots/request-user.webp)

When you ask for something, it lands in **Requests** and the managers are told. You can add a short note ("the 2005 one, not the remake"). Follow along on the Requests page: waiting for approval, approved, declined (with the reason), or available. You get a notification at each step, and you can cancel a request that's still waiting. If someone else already asked for the same title, you're added to theirs so you both hear when it's ready.

Admins can let some people skip approval for movies or shows, or limit how many requests each person makes (Settings → Users).

## Calendar

![Calendar](../screenshots/calendar.webp)

The calendar shows upcoming episodes of the shows you follow and movie releases, by **Month**, **Week** or as an **Agenda**. Filter it to movies or shows, or to only what's missing. Episodes already on the server are marked, so you can see at a glance what's coming tonight.

## Library

![Library](../screenshots/library.webp)

The library is everything on your Plex, Jellyfin or Emby servers. Filter by library, quality, complete or not, and watched or not, and sort by recently added, title or year. **Airing next** and **Recently aired** rows sit on top for shows that are still running. **Find duplicates** (managers) lists titles that are on the server twice.

Collections and lists live under **Collections** and **Lists** in the sidebar. Lists can come from TMDB, mdblist, a saved Discover search or a CSV from Letterboxd, IMDb or Yamtrack.

Books, audiobooks, podcasts and music have their own pages when an admin has connected them.

## Your account and themes

![Account](../screenshots/account.webp)

**Account** (at the bottom of the sidebar) holds:

- **Notifications**: turn on alerts for this device and choose what you hear about.
- **Watchlist**: link Plex or Trakt so what you add to your watchlist there is requested for you.
- **Shows and movies**: only show titles originally in one language (English, say) on Home, Search, Discover and recommendations. It follows the admin's default until you pick your own, and **Every language** shows them all. What's already on the server always shows.
- **Appearance**: 31 themes, in Dark, Light, Retro, Futuristic, 16-bit and Cinemas styles, plus Blockbuster. Your choice follows you to every device.
- **Language**: the everyday screens come in English, Spanish, French, German and Dutch.
- **Security**: change your password, add an authenticator app or passkeys for two-step sign-in, and see where you're signed in.
- **API keys**: for Home Assistant, your own scripts or an AI assistant like Claude (see [API](../api.md) and [AI assistants](../ai-assistants.md)). A key can be read-only, kept to some parts of Cinemask, or act as a lower role.

| Retro | Light |
|---|---|
| ![Retro theme](../screenshots/theme-retro.webp) | ![Light theme](../screenshots/theme-light.webp) |

## On your phone

<p>
  <img src="../screenshots/mobile-home.webp" alt="Home on a phone" width="280" />
  <img src="../screenshots/mobile-show.webp" alt="A show on a phone" width="280" />
</p>

Cinemask fits a phone screen, with the main pages in a bar along the bottom and the rest under **More**. Add it to your home screen (Share → Add to Home Screen on iPhone, or Install app on Android) and it opens like an app, with notifications if you turn them on in Account.
