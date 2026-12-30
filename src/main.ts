// The demo app: the player filling the page, plus a button for the example score.
import "stemmixer.js/styled-controls.css";
import "./styles.css";
import { mountMsczPlayer } from "./index.ts";

const host = document.getElementById("app")!;
const player = mountMsczPlayer(host);

const exampleButton = document.createElement("button");
exampleButton.type = "button";
exampleButton.textContent = "Load example";
host.querySelector(".mscz-player__open")!.after(exampleButton);

async function openExample(): Promise<void> {
  const name = "Orange Hour.mscz";
  exampleButton.disabled = true;
  try {
    // Relative, so that it also works when the app is hosted in a subfolder.
    const response = await fetch(`examples/${encodeURIComponent(name)}`);
    if (!response.ok) throw new Error(`Example download failed (${response.status})`);
    await player.open(new File([await response.blob()], name));
  } catch (error) {
    console.error(error);
  } finally {
    exampleButton.disabled = false;
  }
}

exampleButton.addEventListener("click", () => void openExample());
