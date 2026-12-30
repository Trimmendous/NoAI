# Chat

## Picking a folder

The first pill in the chat box is the folder the agent works in.

- **Automatic workspace**: each new chat gets its own fresh, empty folder. Good for questions; the agent can't see your code.
- **Choose a folder…**: work in one of your projects, so the agent can read and edit its files.
- **Recent**: your last few project folders.

A chat stays in the folder it started in. Picking another folder starts a new chat there.

## Several chats at once

- **Tabs** above the chat area are your open chats. **+** starts a new one.
- **Split panes**: the buttons at the top of a pane split it right or down. Drag a tab onto a pane's edge to split there, or onto its middle to swap it in. Drag the line between panes to resize.
- **Separate windows**: drag a tab outside the window, or use a pane's ↗ button, to open the chat in its own window. It has the same controls as the main window (bypass permissions, model and queued messages). Click that window's **Dock** handle to put it back as a tab, or drag it onto Noai: onto the tabs or the middle of a pane for a tab, onto a pane's edge to split.

## Several chats at once in the sidebar

⌘-click (Ctrl-click on Windows and Linux) chats to pick several, or Shift-click to pick everything between two chats. You can also choose **Select** from a chat's ⋯ menu. A bar above the list shows how many are picked:

- **Move** files them all in a group (or a new one), pins or unpins them, or takes them out of their group.
- **Delete** removes them after one confirmation. Chats that are still running are left alone.
- Drag any picked chat to move them all together.
- Right-click a picked chat for the same menu. **Esc**, **✕** or a plain click clears the selection.

## Finding old chats

Press **⌘K** and type part of a chat's name, or open **Sessions**, which lists every conversation.

## Permissions

Agents ask before doing anything risky. In a chat nobody is there to click "allow", so actions that need approval are refused, unless you tick **Dangerously bypass permissions**, which lets the agent run anything. Only use that in folders you'd be fine losing.

The agent and model menus are greyed out while a reply runs in that chat. You can change them when it ends, or press **Stop**.

You can switch **Dangerously bypass permissions** at any time, even while the agent is working. Switched on mid-reply, it approves whatever the agent is asking and everything else it asks until the reply ends; from the next message the agent starts with permissions bypassed. Switch it off and the agent asks again. The box around the message field turns red while it's on. ⌘K › **Bypass permissions in this chat** does the same.

To carry on after a reply stopped partway, send a message such as "continue", or use ⌘K › **Continue this chat**.

## Agent commands

Type `/` at the start of a message to see the agent's own commands, as in its terminal app: built-in ones, your custom commands and skills, each with what it does. Keep typing to narrow the list, use ↑/↓ to choose, Tab or Enter to fill one in, and Esc to close the list. Noai asks the agent itself for this list, so it follows the agent's updates and your own commands. Claude Code, Gemini CLI and Antigravity can list their commands this way. Gemini CLI and Antigravity run commands only in chats that ask before acting; with permissions bypassed, the text goes to the model as a message. Commands from a project's own folder appear after the agent's first reply there. Commands are sent to the agent as written. Claude Code, for example, understands `/context`, `/cost`, `/model`, `/mcp`, `/compact`, `/clear` and your own custom commands and skills. Most answer without calling a model. `/clear` starts the chat on a fresh session, and the agent forgets what came before. Commands that only work in Claude Code's full-screen terminal (`/help`, `/status`) reply that they aren't available here. A command the agent doesn't know is sent to the model as an ordinary message.

## Run a command from a reply

When a reply contains a shell command, press **Run** above it. The output opens underneath. Hide it, copy it, or press **Stop** to end the command.

- The command runs in the chat's folder, as you. The agent's permission settings don't apply to it, so read it first.
- Noai asks before commands that look risky, such as ones that use `sudo` or delete files. It can't recognise every risky command.
- If a command asks for a password or a yes or no, answer in the box under the output. Passwords are hidden as you type and never saved; the eye button shows what you typed.
- The agent doesn't see the output by itself. **Add to message** puts the command and its output in your message box, so you can check it, add a question and send it.
- Output is kept until you close Noai. Run isn't available on Windows yet.
