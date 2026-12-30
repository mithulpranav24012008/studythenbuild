# Checking what you built

Tests passing and a clean build do not show that it works for a person. Do the parts that fit the project, and tell the user which ones you could not do.

## Every project

- **Use it as its user would.** Go through each feature on the user's list in the running project. Include an empty start, bad input, undo, and closing and reopening it.
- **Fill it with realistic data.** Wrong wording, crowded layouts and unclear states show up only when it is full. Keep sample data out of what you ship.
- **Look at everything you generate.** Open each icon, image, export and document at its final size. The right dimensions and file type do not mean the right picture.
- **Test the riskiest rules at their edges.** For dates: time zones, clock changes, the end of the day. For money: rounding. For files: empty, huge and damaged ones.
- **Try a fresh copy.** Clone or unpack it in an empty folder and follow the README exactly.
- **Find the cause before you blame or excuse it.** If something is slow or blank, compare it with a near-empty example in the same place. Do not put it down to the machine without that check.

## Websites and web apps

- **Test in the browsers people will use.** Chrome does not show Safari's problems. On a Mac with Xcode, use Safari in the iPhone simulator. Otherwise ask the user to try it on their phone, and say what to look for.
- **On a phone, look for:** suggestions that misread a field (a field called "name" offers contacts), empty date and time fields that show as blank boxes, hover styles that stay after a tap, controls wider than their form, and the keyboard covering buttons.
- **Installable apps:** install it, look at the icon on the home screen, open it from there, then close it fully and reopen it.
- **Offline:** cut the network and reload. A service worker being registered does not prove that it works.
- **Hosting:** test the address people will use. Sites served from a subfolder break absolute paths.
- **Updates:** publish a change and check that someone with the old version gets the new one.

## Phone, desktop and command-line software

- Run it on the oldest and newest system versions you can reach, or in a simulator, and name the ones you tried.
- Check first launch, denied permissions, and what is left after removing it.
- For command-line tools: run it from another folder, pipe its output, pass wrong arguments, and check exit codes.

## Publishing

Only when the user asks for it.

- Search the files for passwords, keys, personal paths and private names.
- Check which email address the commits will show. If the user keeps theirs private, use the host's no-reply address for this repository.
- Agree on a license. Without one, nobody may reuse the code.
- Leave the installed skills out, unless their licenses allow sharing and their license text comes with them. Credit them in the README.
- Check whether the name is already used by a similar project.
- Afterwards, open the public page and test the published version, not only your copy.
