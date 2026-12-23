# Security

Flockwork starts coding agents that run commands on your Mac with your rights. It is not a sandbox. Please report problems in private.

**How:** on GitHub open **Security > Report a vulnerability** in this repository. Say what an attacker can do, the steps, and the commit you ran. Do not open an issue for it, and leave out real tokens and chats.

**What counts**, for example:

- A command runs that the user did not allow, or did not see whole beside **Allow**.
- A project gets trusted without the user, or something of its repository runs before that.
- A page, a file or another program on the Mac reaches the engine's local port, or answers in the user's name.
- Text from outside passes as the user's own word.
- A password, a token or a chat ends up in a log, in a file that others can read, or outside the Mac.

**What does not:** what `claude` or `agy` do by themselves (report that to Anthropic or Google), and what an agent does after the user allowed it.

Only the newest `main` gets fixes. This is a project of one person in their free time, so an answer can take some days.
