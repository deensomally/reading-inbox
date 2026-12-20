# Reading Box · visual review

These are captures of the built subscription readers using the **same ten fictional stories** and authored cached results. The earlier reader is the [PR #18 release](https://github.com/deensomally/reading-inbox/commit/f36bfbd0ac2f887bd33a48e9ec2484bb920910d5). The current reader is built from this branch. The model labels illustrate how the UI attributes a result. These examples did not go through inference.

## Open straight into reading

| Earlier phone                                                                      | Current phone                                                                                            |
| ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| ![Earlier dark inbox with header, navigation and filter controls](before-dark.png) | ![Dark inbox with compact bar, four complete short summaries and a headline without one](after-dark.png) |
| ![Earlier light inbox](before-light.png)                                           | ![Light reading column with mixed Essence availability](after-light.png)                                 |

At 412 × 915 CSS pixels, the controls before the first row shrink from about 380 px to 56 px. Four complete short headline-and-Essence entries and one unsummarised headline fit at this size. Longer headlines wrap, and the reader can enlarge the type. Also compare the wider phone [before](before-wide-phone.png) and [after](after-wide-phone.png) at 465 × 1037. The captures exclude OS and browser bars.

## Reading depths

Open **Menu → Application settings → Reading depths**. These settings apply to the paired library. The two controls below have no effect on provider activation or the background budget. [How the switches and sync work](../READING_PREFERENCES.md)

| Dark                                                                                  | Light                                                               |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| ![Application settings with Brief on and Understanding off](application-settings.png) | ![The same Reading depths switches in light mode](depths-light.png) |

The same fictional river article at 412 × 915 CSS pixels shows each reading path. These Milestone 10 captures show the original numbering. The [current reader](../READER_CLARITY.md#visual-comparison) groups the available labels on the left without numbers. The next action from Brief is **Read original** by default.

| Default, Brief enabled                                           | Both optional depths off                           |
| ---------------------------------------------------------------- | -------------------------------------------------- |
| ![Essence, Brief and Original, with Brief selected](article.png) | ![Essence and Original only](essence-original.png) |

| Only Understanding enabled                                                                        | Both optional depths on                                          |
| ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| ![Understanding selected as step two between Essence and Original](independent-understanding.png) | ![Understanding selected as step three of four](full-depths.png) |

## When a summary is missing

| Earlier passage                                                                               | Reading while scrolling                                                                                                         |
| --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| ![The old reader shows a fictional photograph credit for the night train](before-caption.png) | ![No bar while scrolling down, just a headline for the night train, and an explicit excerpt qualification below it](scroll.png) |

**The last night train across the valley** starts with a photograph credit. The revised list leaves the headline alone, even if that text can be read in the article. The next story, **How sleep reshapes a memory**, has an excerpt-based summary with an explicit qualification.

## Actions stay close

| Menu                                                         | Date or long press                                                  | Article                                                                                 |
| ------------------------------------------------------------ | ------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| ![Collections and secondary actions in a drawer](drawer.png) | ![Open Original, save or archive from a story](article-actions.png) | ![Brief with source scope, AI attribution and supporting passages control](article.png) |

| Search                                          | Filter and sort                                                                      | Application settings                                                                         |
| ----------------------------------------------- | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| ![An offline query and match count](search.png) | ![Composable filters and grouping with an optional Essence-only filter](filters.png) | ![Reading depths, loading preference, gestures and fictional demo](application-settings.png) |

| Home preparation                                                            | Opt-in controls                                                                    |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| ![Selected example availability, time allowance and pause](preparation.png) | ![A draft change showing window sizes and optional hours](preparation-options.png) |

The preparation figures come from the disposable fixture. The second view shows an unsaved edit. History starts off.

## Wider screens and large type

| Earlier                                                              | Current                                                                                |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| [![Previous laptop layout](before-laptop.png)](before-laptop.png)    | [![Single editorial column at 1366 by 768](after-laptop.png)](after-laptop.png)        |
| [![Previous desktop layout](before-desktop.png)](before-desktop.png) | [![Constrained reading measure at 1920 by 1080](after-desktop.png)](after-desktop.png) |

| 150% root type                                                        | 200% root type                                                       |
| --------------------------------------------------------------------- | -------------------------------------------------------------------- |
| ![Enlarged headline and Essence in a narrow viewport](large-text.png) | ![Whole title and sentence wrapping at double size](double-text.png) |

These are Chromium viewport checks. [Check the installed PWA, system font scaling, edge gestures and TalkBack separately](../READING_FIRST_WINDOWS.md).

## Try the real interface privately

Use a separate source folder, Node 24 and a fresh Guest profile. The [disposable preview](../READING_FIRST.md#try-the-reader) adds 36 fictional field notes so that scrolling crosses the automatic page boundary.

To reproduce the captures on a development machine, build this revision and the earlier release in separate source folders. Install the Chromium build matching this checkout's Playwright. From this checkout run `node tests/reading/capture.ts test-results/reading-first PATH_TO_OLDER_DIST`, substituting the path to the earlier build's `dist` directory. The comparison uses a new temporary fixture service on loopback for each client. It makes no provider calls.
