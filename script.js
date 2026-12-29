// ---------- Configuration ----------
// On this laptop the API is http://127.0.0.1:8000. If the page is opened through
// the laptop's network IP (e.g. from a phone), the same IP is used for the API.
const pageHost = window.location.hostname;
const API_HOST = !pageHost || pageHost === "localhost" ? "127.0.0.1" : pageHost;
const API_URL = "https://mental-health-score-predictor-1-lgu4.onrender.com/predict";
const TIMEOUT_MS = 15000;

// ---------- Field rules (mirror the StudentData Pydantic model) ----------
const FIELDS = {
  age:                     { type: "int", min: 10, max: 100 },
  gender:                  { type: "choice" },
  country:                 { type: "choice" },
  academic_level:          { type: "choice" },
  most_used_platform:      { type: "choice" },
  purpose_of_use:          { type: "choice" },
  avg_daily_usage_hours:   { type: "float", min: 0, max: 24 },
  daily_unlocks:           { type: "int", min: 0 },
  study_hours:             { type: "float", min: 0, max: 24 },
  physical_activity_hours: { type: "float", min: 0, max: 24 },
  sleep_hours_per_night:   { type: "float", min: 0, max: 24 },
  stress_level:            { type: "choice" },
};

// ---------- Elements ----------
const form = document.getElementById("predict-form");
const submitBtn = document.getElementById("submit-btn");
const submitText = document.getElementById("submit-text");
const formStatus = document.getElementById("form-status");
const resultCard = document.getElementById("result");
const scoreEl = document.getElementById("score");
const errorEl = document.getElementById("error-message");
const staleEl = document.getElementById("stale");

let activeRequest = null; // AbortController of the request in progress

// ---------- Reading and validating ----------
function rawValue(name) {
  const control = form.elements[name];
  // A number input reports "" for unreadable text, so flag it separately
  if (control.validity && control.validity.badInput) return "invalid";
  return control.value.trim();
}

/** Returns an error message, or "" when the value is valid. */
function validate(name) {
  const rule = FIELDS[name];
  const value = rawValue(name);

  if (value === "") return rule.type === "choice" ? "Please choose an option." : "This field is required.";
  if (rule.type === "choice") return "";

  const number = Number(value);
  if (!Number.isFinite(number)) return "Enter a valid number.";
  if (rule.type === "int" && !Number.isInteger(number)) return "Enter a whole number.";
  if (number < rule.min || (rule.max !== undefined && number > rule.max)) {
    return rule.max === undefined
      ? `Enter ${rule.min} or more.`
      : `Enter a value from ${rule.min} to ${rule.max}.`;
  }
  return "";
}

function showFieldError(name, message) {
  const errorBox = document.getElementById(`${name}-error`);
  const wrapper = errorBox.closest(".field");
  errorBox.textContent = message;
  wrapper.classList.toggle("invalid", Boolean(message));

  const control = form.elements[name];
  const inputs = control instanceof RadioNodeList ? [...control] : [control];
  inputs.forEach((input) => input.setAttribute("aria-invalid", String(Boolean(message))));
}

function validateAll() {
  let firstInvalid = null;
  for (const name of Object.keys(FIELDS)) {
    const message = validate(name);
    showFieldError(name, message);
    if (message && !firstInvalid) firstInvalid = name;
  }
  if (firstInvalid) {
    const control = form.elements[firstInvalid];
    (control instanceof RadioNodeList ? control[0] : control).focus();
  }
  return !firstInvalid;
}

/** Builds the JSON body with the data types the backend expects. */
function buildPayload() {
  const payload = {};
  for (const [name, rule] of Object.entries(FIELDS)) {
    const value = rawValue(name);
    payload[name] = rule.type === "choice" ? value : Number(value);
  }
  return payload;
}

// ---------- UI state ----------
function setLoading(isLoading) {
  submitBtn.disabled = isLoading;
  submitBtn.classList.toggle("loading", isLoading);
  submitText.textContent = isLoading ? "Predicting..." : "Predict Mental Health Score";
}

function setStatus(message, kind = "") {
  formStatus.textContent = message;
  formStatus.className = `status ${kind}`;
}

function showResult(state) {
  resultCard.dataset.state = state;
}

function revealResult() {
  resultCard.focus({ preventScroll: true });
  resultCard.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

// ---------- API call ----------
/** Turns a non-2xx response into a readable message. */
async function describeHttpError(response) {
  if (response.status === 422) {
    const body = await response.json().catch(() => null);
    if (Array.isArray(body?.detail)) {
      body.detail.forEach((item) => {
        const name = item.loc?.[item.loc.length - 1];
        if (name in FIELDS) showFieldError(name, item.msg);
      });
      const list = body.detail.map((item) => `${item.loc?.slice(1).join(".")}: ${item.msg}`);
      return `The server rejected the data. ${list.join("; ")}`;
    }
  }
  return `The server returned an error (HTTP ${response.status}). Check the Uvicorn terminal.`;
}

async function requestPrediction(payload, signal) {
  const response = await fetch(API_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal,
  });

  if (!response.ok) throw new Error(await describeHttpError(response));

  const data = await response.json().catch(() => null);
  if (typeof data?.predicted_mental_health_score !== "number") {
    throw new Error("The server sent a response without a predicted score.");
  }
  return data.predicted_mental_health_score;
}

async function handleSubmit(event) {
  event.preventDefault();
  if (activeRequest) return; // no duplicate submissions

  if (!validateAll()) {
    setStatus("Please fix the highlighted fields.", "failure");
    return;
  }

  const controller = new AbortController();
  activeRequest = controller;
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, TIMEOUT_MS);

  setLoading(true);
  setStatus("");
  showResult("loading");
  staleEl.hidden = true;
  const sent = JSON.stringify(buildPayload());

  try {
    const score = await requestPrediction(JSON.parse(sent), controller.signal);
    if (activeRequest !== controller) return; // form was reset meanwhile
    scoreEl.textContent = score.toFixed(2);
    staleEl.hidden = JSON.stringify(buildPayload()) === sent;
    showResult("success");
    setStatus("Prediction received.", "success");
    revealResult();
  } catch (error) {
    if (activeRequest !== controller) return;
    if (timedOut) {
      errorEl.textContent = "The server took too long to respond. Check the Uvicorn terminal and try again.";
    } else if (error instanceof TypeError) {
      // fetch throws TypeError when the server is down or the browser blocks the reply
      errorEl.textContent = `Could not get a reply from ${API_URL}. Check that the backend is running, that CORS allows this page, and that the Uvicorn terminal shows no error.`;
    } else {
      errorEl.textContent = error.message;
    }
    showResult("error");
    setStatus("Prediction failed.", "failure");
    revealResult();
  } finally {
    clearTimeout(timer);
    if (activeRequest === controller) {
      activeRequest = null;
      setLoading(false);
    }
  }
}

// ---------- 24-hour bar ----------
function updateDayBar() {
  let total = 0;
  let filled = 0;
  const values = [...document.querySelectorAll(".seg")].map((segment) => {
    const name = segment.dataset.field;
    const valid = validate(name) === "";
    const hours = valid ? Number(rawValue(name)) : 0;
    if (valid) filled += 1;
    total += hours;
    document.querySelector(`[data-value="${name}"]`).textContent = valid ? `${hours} h` : "–";
    return { segment, hours };
  });

  // Scale down if the total passes 24 so the bar never overflows
  const scale = Math.max(total, 24);
  values.forEach(({ segment, hours }) => { segment.style.width = `${(hours / scale) * 100}%`; });

  const rounded = Math.round(total * 100) / 100;
  let note = "Fill in your hours to see how your day adds up.";
  if (rounded > 24) note = `These add up to ${rounded} h. Check your entries, unless some activities overlap.`;
  else if (filled > 0) note = `${rounded} h entered. Activities can overlap, so this is only a guide.`;
  document.getElementById("day-note").textContent = note;
}

// ---------- Events ----------
function handleChange(event) {
  const { name } = event.target;
  if (!(name in FIELDS)) return;
  // Re-check while typing only if an error is already showing
  if (event.type === "change" || event.target.closest(".field").classList.contains("invalid")) {
    showFieldError(name, validate(name));
  }
  if (resultCard.dataset.state === "success") staleEl.hidden = false;
  updateDayBar();
}

function handleReset() {
  activeRequest?.abort();
  activeRequest = null;
  setLoading(false);
  setStatus("");
  showResult("empty");
  Object.keys(FIELDS).forEach((name) => showFieldError(name, ""));
  setTimeout(updateDayBar, 0); // runs after the browser has cleared the fields
}

form.addEventListener("submit", handleSubmit);
form.addEventListener("reset", handleReset);
form.addEventListener("input", handleChange);
form.addEventListener("change", handleChange);

document.getElementById("again-btn").addEventListener("click", () => {
  form.reset();
  form.elements.age.focus();
});
document.getElementById("retry-btn").addEventListener("click", () => form.requestSubmit());
