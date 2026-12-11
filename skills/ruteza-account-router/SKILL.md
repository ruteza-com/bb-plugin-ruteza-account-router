---
name: ruteza-account-router
description: Find the account used for the last successful request in a chat routed through Ruteza Account Router.
---

Open Ruteza Account Router settings to set a project pool and the order of its accounts. Run `bb ruteza-accounts chat <thread-id>` to see which account returned the chat's most recent successful HTTP response. The result describes the start of the response. `observed:false` means the router has yet to observe a successful response for that chat.
