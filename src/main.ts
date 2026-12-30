// The demo app: the player filling the page, plus a button for the example score.
import "stemmixer.js/styled-controls.css";
import "./styles.css";
import { mountMsczPlayer } from "./index.ts";

const host = document.getElementById("app")!;
declare const SPLIT_SOUNDS: boolean;
const player = mountMsczPlayer(host, {
  sounds: SPLIT_SOUNDS
    ? [
        { name: "GeneralUser GS", url: "sounds/general-user/" },
        { name: "MS Basic", url: "sounds/ms-basic/" },
      ]
    : undefined,
});

const exampleButton = document.createElement("button");
exampleButton.type = "button";
exampleButton.textContent = "Load example";
host.querySelector(".mscz-player__open")!.after(exampleButton);

const PARTS = [
  "Alto Saxophone",
  "Tenor Saxophone",
  "Trumpet in B♭",
  "Trombone",
  "Baritone Saxophone",
  "Tuba",
  "Drumset",
];

// Relative, so that it also works when the app is hosted in a subfolder.
const exampleUrl = (name: string) => `examples/${encodeURIComponent(name)}`;

function exampleSheet(part?: string) {
  const name = part ? `Orange Hour - ${part}` : "Orange Hour";
  return { part, pdf: exampleUrl(`${name}.pdf`), positions: exampleUrl(`${name}.mpos`) };
}

async function openExample(): Promise<void> {
  exampleButton.disabled = true;
  try {
    // Played from MuseScore's exports; the .mscz is only downloaded and converted for the notation view.
    await player.open({
      title: "Orange Hour",
      midi: exampleUrl("Orange Hour.mid"),
      score: exampleUrl("Orange Hour.mscz"),
      sheets: [undefined, ...PARTS].map(exampleSheet),
    });
  } catch (error) {
    console.error(error);
  } finally {
    exampleButton.disabled = false;
  }
}

exampleButton.addEventListener("click", () => void openExample());
