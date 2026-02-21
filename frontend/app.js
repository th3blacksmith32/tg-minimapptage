const tg = window.Telegram.WebApp;
tg.expand();

let balance = 0;

function animateCount(element, target, duration = 1500) {
  let start = 0;
  const step = target / (duration / 16);

  const interval = setInterval(() => {
    start += step;
    if (start >= target) {
      start = target;
      clearInterval(interval);
    }
    element.innerText = Math.floor(start).toLocaleString();
  }, 16);
}

function startIntro(user) {
  const now = Date.now();
  const fakeCreated = now - (365 * 24 * 60 * 60 * 1000); // demo 1 year
  const days = Math.floor((now - fakeCreated) / (1000 * 60 * 60 * 24));
  const reward = days * 20;

  animateCount(document.getElementById("introDays"), days);
  animateCount(document.getElementById("introReward"), reward);

  setTimeout(() => {
    document.getElementById("intro").classList.add("hidden");
    document.getElementById("app").classList.remove("hidden");

    balance = reward;
    document.getElementById("balance").innerText =
      balance.toLocaleString();

  }, 2500);
}

function initTelegram() {
  const user = tg.initDataUnsafe?.user;

  if (user) {
    document.getElementById("username").innerText =
      "@" + (user.username || user.first_name);

    document.getElementById("refLink").innerText =
      "https://t.me/YOUR_NEW_BOT?start=" + user.id;

    const seenKey = `tage_intro_seen_${user.id}`;
    if (localStorage.getItem(seenKey) === "1") {
      const now = Date.now();
      const fakeCreated = now - (365 * 24 * 60 * 60 * 1000);
      const days = Math.floor((now - fakeCreated) / (1000 * 60 * 60 * 24));
      const reward = days * 20;

      document.getElementById("intro").classList.add("hidden");
      document.getElementById("app").classList.remove("hidden");
      balance = reward;
      document.getElementById("balance").innerText = balance.toLocaleString();
    } else {
      startIntro(user);
      localStorage.setItem(seenKey, "1");
    }
  } else {
    document.getElementById("introDays").innerText =
      "Open inside Telegram";
  }
}

function switchTab(tab) {
  document.querySelectorAll(".screen").forEach(s =>
    s.classList.remove("active")
  );
  document.getElementById(tab).classList.add("active");
}

function completeTask(amount) {
  setTimeout(() => {
    balance += amount;
    document.getElementById("balance").innerText =
      balance.toLocaleString();
    alert("Task completed! +" + amount);
  }, 1000);
}

initTelegram();
