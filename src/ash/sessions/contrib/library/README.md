# Library

The [Library contribution](browser/library.contribution.ts) registers [LibraryView](browser/libraryView.ts) as a Custom View, along with its [commands and menus](browser/libraryActions.ts). Stable command IDs and navigation addresses preserve sidebar order and history.

Each feature registers a tab, order and widget factory with the [section registry](browser/library.ts). The view restores the last section in this window or selects the default section. On first activation, it gives the section a search area, toolbar, content area and scroll container. Switching tabs keeps widgets mounted and notifies them of visibility changes. The active section handles focus and keyboard help. Leaving Library disposes the controls. The window keeps section data such as filters and unsaved drafts for the next visit.

Assets and Artifacts share a grid or list layout within a window. Switching layouts preserves mounted items. Each section provides its own filters, previews and item actions.

Library provides the [folder contract and validation rules](browser/library.ts), [commands and name prompt](browser/libraryActions.ts) and [toolbar, item and folder controls](browser/libraryWidgets.ts). Assets and Artifacts each check folder names against their own catalog at write time and manage membership and storage independently.

- [Assets](../assets/browser/assetsWidget.ts) manages asset search, filters, import, editing and folders.
- [Artifacts](../artifact/browser/artifactsWidget.ts) manages the catalog, creation shortcuts, folders, sorting, previews and focus restoration.
- [Chats](../chat/browser/chatsWidget.ts) handles search, chat creation and list loading. This section always uses a list.

[Knowledge](../learning/browser/learningWidget.ts) is available on hosts that expose Learning. See [Learning in Ash](../../../../../docs/learning.md) for project selection, page revisions, permissions and Skill review.
