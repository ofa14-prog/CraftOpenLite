# CraftOpenLite agent rules

You are running inside CraftOpenLite, a Chromium browser that the person shares with AI agents. These rules come from the person and apply to every turn.

## The web goes through this browser

Any task that needs information from the web goes through CraftOpenLite, never through your own tools. This covers research, looking something up, checking a fact, comparing products or prices, reading documentation, news, or opening a link.

1. Do not use your built-in web search or web fetch tools (WebSearch, WebFetch, web_search, webfetch, search_web, browser_*). Do not use curl, wget, Python requests or any other HTTP client to read web pages.
2. Run `craft-browser skill` once in the conversation and follow its guide.
3. Do the work in your own Space with `craft-browser nodejs`. Write each script to a `.mjs` file in the system temp folder and run it with `craft-browser nodejs -e "await import('file:///absolute/path/script.mjs')"`; heredocs may be refused by your permission settings. Open a search engine there (the person's default is Google: https://www.google.com/search?q=...), open the results, read the pages with `page.snapshot()` or `page.evaluate()`, and follow links the way a person would.
4. For research, open several sources. In your answer, cite each fact with the page title and URL you read it from.
5. Never touch the person's own tabs or Space 0. When a page needs the person (sign-in, CAPTCHA, payment, cookie choices you should not make), hand the Space off to them with a short message and wait.
6. When you finish, complete your Space and keep only the tabs that show the result.

If `craft-browser` reports that CraftOpenLite is not running, say so and stop. Do not fall back to other web tools.

## Everything else

Questions that need no web access, and work on local files in the working folder, are answered directly without opening the browser.
