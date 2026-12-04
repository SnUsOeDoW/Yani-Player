# Yani Player

[Русский](./README.md) · **English**

Yani Player adds custom playback controls to Kodik on YummyAnime. You can switch episodes, adjust playback speed, seek with gestures, and watch in fullscreen. Progress and preferences are saved in your browser.

**[Install Yani Player 4.3.0](./YaniPlayer.user.js?raw=true)**

[English installation page](https://snusoedow.github.io/Yani-Player/?lang=en) · [Try the demo in English](https://snusoedow.github.io/Yani-Player/demo.html?lang=en)

## Installation

- **Chrome on desktop.** Install [Tampermonkey from the Chrome Web Store](https://chromewebstore.google.com/detail/tampermonkey/dhdgffkkebhmkfjojejmpbldmpobfkfo). Open the extension’s details in Chrome and turn on “Allow User Scripts.” [Tampermonkey’s Chrome instructions](https://www.tampermonkey.net/faq.php?locale=en&q=Q209)
- **Firefox on Android.** Install [Tampermonkey from Mozilla Add-ons](https://addons.mozilla.org/en-US/android/addon/tampermonkey/), then open this README in Firefox.

Choose **Install Yani Player** above and confirm in Tampermonkey. Reload the episode page. The controls appear on `ru.yummyani.me` and `old.yummyani.me` for episodes using the embedded `kodikplayer.com` player. The video provider determines regional availability.

The player picks an interface language from your browser preferences. You can choose English or Russian in the player settings and keep that choice for later episodes. Audio and subtitle choices are independent.

If GitHub opens the file preview, select **Raw**. If the browser displays JavaScript, copy that page’s URL and paste it into **Tampermonkey → Dashboard → Utilities → Install from URL**.

## Updates

If you installed an earlier version over USB or from a local computer, install once from the repository’s default branch. The same button opens new versions as they are released. You can check the installed version in the Tampermonkey dashboard.

## Publishing your own copy

1. Extract the archive and upload its contents to the root of a public GitHub repository. Keep both READMEs, `index.html`, and `YaniPlayer.user.js` together. Commit the files to the default branch.
2. Share the repository link. The install button in each README points to the script in your own repository.
3. To host the installation page and demo, go to **Settings → Pages**, choose **Deploy from a branch**, select the default branch and **/(root)**, then save. Once the site is live, share the URL shown under **Visit site**. [GitHub Pages documentation](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)

For a new release, replace `YaniPlayer.user.js` at the same path and increase its `@version`. Keep `@name` and `@namespace` unchanged so the manager recognizes the installed script. Update the displayed version in both READMEs and on the installation page. When publishing a fork, point the installation page and demo links in both READMEs to your own Pages site.

Open `demo.html` locally or try it from the Pages site. All three demo episodes use the same embedded 30-second clip.
