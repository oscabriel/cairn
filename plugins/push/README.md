# Notifications

Tells your phone or browser when a session needs your answer, has finished or has failed.

## What it adds

- **Notifications** in Your settings: a switch for the browser you are using. On an iPhone, add Pi to the Home Screen first and open it from there.
- **A notification per session**: a later one replaces the earlier one. Tapping it opens the session.

## Who is told

Everyone who can write to the session and turned this on, except people who have the session in front of them at that moment. A device stops getting notifications when its sign-in ends, when its owner turns it off, or when its push service says it is gone. If a proxy in front of Pi signs you in, Pi cannot see that sign-in end, so turn the switch off on a device you give away. A person can have 20 devices. A run that you stop yourself, and a subagent's own run, tell nobody.

## What leaves this machine

Messages go through your browser's push service (Apple, Google, Mozilla or Microsoft). They carry the session's name and one line about it, encrypted so that only the browser can read them. The server sends to those four services only.
