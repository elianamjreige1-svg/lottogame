
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const { Pool } = require("pg");

let winprice = 0;
let pointamount = 0;
let canplay = false;

const app = express();
const server = http.createServer(app);

const io = new Server(server, {
  cors: {
    origin: "*"
  }
});

app.use(express.json());
app.use(express.static("public"));

// ================= DB =================

const pool = new Pool({
  host: process.env.DB_HOST,
  user: process.env.DB_USER,
  password: process.env.DB_PASS,
  database: process.env.DB_NAME,
  port: Number(process.env.DB_PORT),
  ssl: {
    rejectUnauthorized: false
  }
});

pool.on("error", (err) => {
  console.error("PostgreSQL Pool Error:", err);
});

const query = (sql, params = []) => pool.query(sql, params);

// ================= LOG =================

function log(msg) {
  console.log(msg);
  io.emit("log", msg);
}

// ================= VARIABLES =================

let tickets = [];
let resultsbyuser = [];

// ================= HELPERS =================

function generateNumbers() {
  let nums = [];

  while (nums.length < 3) {
    let n = Math.floor(Math.random() * 16) + 1;

    if (!nums.includes(n)) {
      nums.push(n);
    }
  }

  log("Players: " + tickets.length);
  return nums;
}

function roundTo(num, precision) {
  const factor = Math.pow(10, precision);
  return Math.round(num * factor) / factor;
}

// ================= USERS CRUD =================

// GET
app.get("/users", async (req, res) => {
  try {
    const result = await query(
      "SELECT username, balance FROM users"
    );

    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).send("DB error");
  }
});

// ADD
app.post("/users", async (req, res) => {
  try {
    const { username, password, balance } = req.body;

    await query(
      "INSERT INTO users (username, password, balance) VALUES ($1, $2, $3)",
      [username, password, balance]
    );

    log("User added: " + username);
    res.send("ok");
  } catch (err) {
    console.error(err);
    res.status(500).send("DB error");
  }
});

// UPDATE
app.put("/users/:username", async (req, res) => {
  try {
    const oldUsername = req.params.username;
    const { username, balance } = req.body;

    await query(
      "UPDATE users SET username = $1, balance = $2 WHERE username = $3",
      [username, balance, oldUsername]
    );

    log("User updated: " + oldUsername + " -> " + username);
    res.send("ok");
  } catch (err) {
    console.error(err);
    res.status(500).send("DB error");
  }
});

// DELETE
app.delete("/users/:username", async (req, res) => {
  try {
    const username = req.params.username;

    await query(
      "DELETE FROM users WHERE username = $1",
      [username]
    );

    log("User deleted: " + username);
    res.send("ok");
  } catch (err) {
    console.error(err);
    res.status(500).send("DB error");
  }
});

// ================= GAME =================

let jackpot = 0;

// START
app.get("/start", async (req, res) => {
  try {
    const result = await query(
      "SELECT * FROM lottoprice WHERE id = 1"
    );

    if (result.rows.length > 0) {
      log("winprice = hi");
    } else {
      log("winprice = 0");
    }

    res.send("ok");
  } catch (err) {
    console.error(err);
    res.status(500).send("DB error");
  }
});

// TICKET
app.post("/ticket", async (req, res) => {
  const { userId, numbers } = req.body;

  if (!canplay) {
    return res.json({ message: "Game closed" });
  }

  try {
    const result = await query(
      "UPDATE users SET played = 1, balance = balance - 3 WHERE username = $1 AND played = 0",
      [userId]
    );

    jackpot = roundTo(Number(winprice), 2).toFixed(2);

    // Already played
    if (result.rowCount === 0) {
      io.emit("updatedjackpot", {
        message: "Already played",
        jackpot: jackpot
      });

      return res.json({
        message: "Already played",
        jackpot: jackpot
      });
    }

    tickets.push({ userId, numbers });

    winprice = Number(winprice) + 2.7;
    winprice = roundTo(winprice, 2).toFixed(2);

    jackpot = winprice;

    res.json({
      message: "Ticket submitted",
      jackpot: jackpot
    });

    io.emit("updatedjackpot", {
      message: "Ticket submitted",
      jackpot: jackpot
    });

  } catch (err) {
    console.error(err);
    res.status(500).send("DB error");
  }
});

// DRAW
app.get("/draw", async (req, res) => {
  try {
    const draw = generateNumbers();
    let results = [];
    let totalmatches = 0;

    winprice = roundTo(winprice, 2).toFixed(2);

    tickets.forEach(ticket => {
      const playerNumbers = ticket.numbers.map(Number);

      let matches = playerNumbers.filter(
        n => draw.includes(n)
      ).length;

      let reward = 0;

      if (matches === 1) reward = 1;
      else if (matches === 2) reward = 8;
      else if (matches === 3) reward = 200;

      if (reward > 0) {
        resultsbyuser.push(ticket.userId, reward);
        totalmatches += reward;
      }

      results.push({
        userId: ticket.userId,
        numbers: ticket.numbers,
        matches: reward,
        win: reward + " $"
      });
    });

    if (totalmatches === 0) {
      pointamount = 0;
    } else {
      pointamount = roundTo(winprice / totalmatches, 2).toFixed(2);
    }

    // Update balances
    for (let i = 0; i < resultsbyuser.length; i += 2) {
      const username = resultsbyuser[i];
      const value = resultsbyuser[i + 1] * pointamount;

      await query(
        "UPDATE users SET balance = balance + $1 WHERE username = $2",
        [value, username]
      );
    }

    io.emit("result", {
      draw: draw.join(" "),
      results,
      winp: winprice,
      pointamount
    });

    log("Draw: " + draw.join(", "));
    log("Total: " + winprice);
    log("Point value: " + pointamount);

    tickets = [];
    resultsbyuser = [];

    if (pointamount != 0) {
      winprice = 0;
    }

    canplay = false;

    await query(
      "UPDATE lottoprice SET winprice = $1 WHERE id = 1",
      [winprice]
    );

    res.json({ draw });

  } catch (err) {
    console.error(err);
    res.status(500).send("DB error");
  }
});

// REGISTER
app.post("/register", async (req, res) => {
  try {
    const username = req.body.username.toLowerCase();
    const pa = req.body.passwd;

    let olduser = 0;

    const result = await query(
      "SELECT * FROM users WHERE username = $1 AND password = $2",
      [username, pa]
    );

    if (result.rows.length > 0) {
      const user = result.rows[0];

      if (user.played == 1) {
        olduser = 1;
      }

      const jackpotValue = roundTo(winprice, 2).toFixed(2);

      res.json({
        userId: username,
        num: user.roundtype,
        balance: roundTo(user.balance, 2).toFixed(2),
        old: olduser,
        jackpot: jackpotValue,
        usernbs: tickets
          .filter(obj => obj.userId === username)
          .flatMap(obj => obj.numbers),
        canplay: canplay
      });

    } else {
      res.json({ userId: null });
    }

  } catch (err) {
    console.error(err);
    res.status(500).send("DB error");
  }
});

// AGAIN
app.get("/again", async (req, res) => {
  try {
    canplay = true;
    tickets = [];
    resultsbyuser = [];

    await query("UPDATE users SET played = 0");

    log("Game reset");
    io.emit("announce", { ancmtmsg: "done" });

    const result = await query(
      "SELECT * FROM lottoprice WHERE id = 1"
    );

    if (result.rows.length > 0) {
      const w = result.rows[0].winprice;
      winprice = roundTo(Number(w), 2).toFixed(2);
    } else {
      winprice = 0;
    }

    log("winprice = " + winprice);

    res.send("ok");

  } catch (err) {
    console.error(err);
    res.status(500).send("DB error");
  }
});

// ================= SERVER =================

async function startServer() {
  try {
    // Preserve the existing startup reset.
    await query("UPDATE users SET played = 0");

    const result = await query(
      "SELECT * FROM lottoprice WHERE id = 1"
    );

    if (result.rows.length > 0) {
      winprice = Number(result.rows[0].winprice);
      winprice = roundTo(winprice, 2).toFixed(2);
    } else {
      winprice = 0;
    }

    const PORT = process.env.PORT || 3000;

    server.listen(PORT, () => {
      console.log("Server running on port " + PORT);
    });

  } catch (err) {
    console.error("Server startup error:", err);
    process.exit(1);
  }
}

startServer();
