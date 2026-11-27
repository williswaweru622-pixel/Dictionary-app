"use strict";

const API_URL = "https://api.dictionaryapi.dev/api/v2/entries/en/";
const TIMEOUT_MS = 10000;                       // give up on a hung request
const WORD_PATTERN = /^\p{L}[\p{L}'\u2019\- ]*$/u; // letters, hyphens, apostrophes, spaces
const MAX_WORD_LENGTH = 60;

const form = document.getElementById("search-form");
const input = document.getElementById("search-input");
const searchButton = document.getElementById("search-button");
const results = document.getElementById("results");
const statusEl = document.getElementById("status");
const card = document.getElementById("word-card");
const titleEl = document.getElementById("word-title");
const phoneticEl = document.getElementById("phonetic");
const playButton = document.getElementById("play-button");
const audioNote = document.getElementById("audio-note");
const meaningsEl = document.getElementById("meanings");
const sourceEl = document.getElementById("source");
const audioPlayer = document.getElementById("audio-player");

const cache = new Map();   // word -> parsed result, so repeat lookups are instant
let currentRequest = null; // AbortController of the newest search

/* ---------- 1. Fetch data from the API ---------- */
async function fetchWord(word, signal) {
  const response = await fetch(API_URL + encodeURIComponent(word), { signal });
  if (response.status === 404) throw new Error("NOT_FOUND");
  if (!response.ok) throw new Error("REQUEST_FAILED");

  const data = await response.json();
  if (!Array.isArray(data) || data.length === 0) throw new Error("NOT_FOUND");
  return data;
}

/* ---------- 2. Parse the response ---------- */
// The API sometimes returns audio links like "//host/file.mp3" or "http://...".
function toHttps(url) {
  if (!url) return "";
  return url.startsWith("//") ? "https:" + url : url.replace(/^http:/, "https:");
}

function normalize(data) {
  const first = data[0];
  const phonetics = data.flatMap(entry => entry.phonetics || []);
  const withAudio = phonetics.find(p => p.audio);
  const withText = phonetics.find(p => p.text);

  return {
    word: first.word,
    phonetic: first.phonetic || (withText && withText.text) || "",
    audioUrl: toHttps(withAudio && withAudio.audio),
    sourceUrl: (first.sourceUrls && first.sourceUrls[0]) || "",
    meanings: data.flatMap(entry => entry.meanings || []).map(meaning => ({
      partOfSpeech: meaning.partOfSpeech,
      definitions: (meaning.definitions || []).map(d => ({
        text: d.definition,
        example: d.example || ""
      })),
      synonyms: [...new Set([
        ...(meaning.synonyms || []),
        ...(meaning.definitions || []).flatMap(d => d.synonyms || [])
      ])]
    }))
  };
}

/* ---------- 3. Update the DOM ---------- */
function render(result) {
  titleEl.textContent = result.word;
  renderPhonetic(result.phonetic);
  setupAudio(result);

  meaningsEl.replaceChildren(...result.meanings.map(buildMeaning));
  if (!result.meanings.some(m => m.synonyms.length)) {
    meaningsEl.append(makeNote("No synonyms listed for this word."));
  }

  if (result.sourceUrl) {
    const link = document.createElement("a");
    link.href = result.sourceUrl;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = "Wiktionary";
    sourceEl.replaceChildren("Source: ", link);
    sourceEl.hidden = false;
  } else {
    sourceEl.hidden = true;
  }

  // Keep the live region in the DOM (hidden visually) so screen readers hear the result.
  statusEl.className = "visually-hidden";
  statusEl.textContent = "Showing results for " + result.word;

  card.hidden = false;
  card.style.animation = "none"; // restart the reveal animation for each word
  void card.offsetWidth;
  card.style.animation = "";
}

function renderPhonetic(text) {
  phoneticEl.classList.toggle("missing", !text);
  if (text) {
    const label = document.createElement("span");
    label.className = "visually-hidden";
    label.textContent = "Pronunciation: ";
    phoneticEl.replaceChildren(label, text);
  } else {
    phoneticEl.textContent = "Pronunciation not available";
  }
}

function setupAudio(result) {
  audioPlayer.pause();
  playButton.classList.remove("playing");
  audioNote.hidden = true;

  if (result.audioUrl) {
    audioPlayer.src = result.audioUrl;
    playButton.setAttribute("aria-label", "Listen to the pronunciation of " + result.word);
    playButton.hidden = false;
  } else {
    audioPlayer.removeAttribute("src");
    playButton.hidden = true;
    showAudioNote("Audio not available for this word.");
  }
}

function showAudioNote(message) {
  audioNote.textContent = message;
  audioNote.hidden = false;
}

function makeNote(message) {
  const p = document.createElement("p");
  p.className = "note";
  p.textContent = message;
  return p;
}

function buildMeaning(meaning, index) {
  const section = document.createElement("section");
  section.className = "meaning";
  const headingId = "pos-" + index;
  section.setAttribute("aria-labelledby", headingId);

  const heading = document.createElement("h4");
  heading.className = "part-of-speech";
  heading.id = headingId;
  heading.textContent = meaning.partOfSpeech;
  section.appendChild(heading);

  const list = document.createElement("ol");
  list.className = "definitions";
  meaning.definitions.forEach(d => {
    const item = document.createElement("li");
    item.textContent = d.text;
    if (d.example) {
      const example = document.createElement("span");
      example.className = "example";
      example.textContent = "\u201C" + d.example + "\u201D";
      item.appendChild(example);
    }
    list.appendChild(item);
  });
  section.appendChild(list);

  if (meaning.synonyms.length) {
    section.appendChild(buildSynonyms(meaning));
  }
  return section;
}

function buildSynonyms(meaning) {
  const list = document.createElement("ul");
  list.className = "synonyms";
  list.setAttribute("aria-label", "Synonyms for " + meaning.partOfSpeech);

  const label = document.createElement("li");
  label.className = "synonyms-label";
  label.setAttribute("aria-hidden", "true");
  label.textContent = "Synonyms:";
  list.appendChild(label);

  meaning.synonyms.forEach(word => {
    const item = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "synonym";
    button.textContent = word;
    button.setAttribute("aria-label", "Look up " + word);
    button.addEventListener("click", () => {
      input.value = word;
      search(word);
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
    item.appendChild(button);
    list.appendChild(item);
  });
  return list;
}

/* ---------- Loading and error messages ---------- */
function showStatus(message, { error = false, loading = false } = {}) {
  audioPlayer.pause();
  playButton.classList.remove("playing");
  card.hidden = true;
  statusEl.className = error ? "error" : "";
  statusEl.replaceChildren();
  if (loading) {
    const spinner = document.createElement("span");
    spinner.className = "spinner";
    spinner.setAttribute("aria-hidden", "true");
    statusEl.appendChild(spinner);
  }
  statusEl.append(message);
}

function setLoading(isLoading) {
  searchButton.disabled = isLoading;
  results.setAttribute("aria-busy", String(isLoading));
}

/* ---------- 4. User actions ---------- */
// Returns an error message, or "" when the input is acceptable.
function validate(word) {
  if (!word) return "Type a word to search.";
  if (word.length > MAX_WORD_LENGTH || !WORD_PATTERN.test(word)) {
    return "Use letters only. Hyphens and apostrophes are fine.";
  }
  return "";
}

async function search(rawWord) {
  const word = rawWord.trim().replace(/\s+/g, " ");
  const problem = validate(word);
  if (problem) {
    showStatus(problem, { error: true });
    input.focus();
    return;
  }

  if (currentRequest) currentRequest.abort(); // cancel the older search
  const key = word.toLowerCase();

  if (cache.has(key)) {
    currentRequest = null;
    setLoading(false);
    render(cache.get(key));
    return;
  }

  const controller = new AbortController();
  currentRequest = controller;
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, TIMEOUT_MS);

  setLoading(true);
  showStatus("Searching for \u201C" + word + "\u201D\u2026", { loading: true });

  try {
    const result = normalize(await fetchWord(word, controller.signal));
    cache.set(key, result);
    render(result);
  } catch (error) {
    if (error.name === "AbortError" && !timedOut) return; // replaced by a newer search
    if (timedOut) {
      showStatus("The dictionary took too long to respond. Try again.", { error: true });
    } else if (error.message === "NOT_FOUND") {
      showStatus("No definition found for \u201C" + word + "\u201D. Check the spelling or try another word.", { error: true });
    } else {
      showStatus("Could not reach the dictionary. Check your connection and try again.", { error: true });
    }
  } finally {
    clearTimeout(timer);
    if (currentRequest === controller) setLoading(false);
  }
}

form.addEventListener("submit", event => {
  event.preventDefault();
  search(input.value);
});

playButton.addEventListener("click", () => {
  if (!audioPlayer.paused) {
    audioPlayer.pause();
    audioPlayer.currentTime = 0;
    return;
  }
  audioNote.hidden = true;
  audioPlayer.play().catch(error => {
    if (error.name !== "AbortError") showAudioNote("The audio could not be played. Try again later.");
  });
});

audioPlayer.addEventListener("play", () => playButton.classList.add("playing"));
audioPlayer.addEventListener("pause", () => playButton.classList.remove("playing"));
audioPlayer.addEventListener("ended", () => playButton.classList.remove("playing"));
audioPlayer.addEventListener("error", () => {
  playButton.classList.remove("playing");
  if (audioPlayer.getAttribute("src")) showAudioNote("The audio could not be played. Try again later.");
});

input.focus();