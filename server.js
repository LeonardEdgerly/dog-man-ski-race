const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' }
});

app.use(express.static(path.join(__dirname, 'public')));

// Game rooms storage
const rooms = {};

// Generate a simple 4-letter room code
function generateRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  let code = '';
  for (let i = 0; i < 4; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

// Character definitions
const CHARACTERS = [
  { id: 'dogman', name: 'Dog Man', color: '#4A90D9', accent: '#2C5F8A' },
  { id: 'petey', name: 'Li\'l Petey', color: '#FF9933', accent: '#CC7722' },
  { id: 'chief', name: 'Chief', color: '#CC3333', accent: '#992222' },
  { id: 'zuzu', name: 'Zuzu', color: '#9933CC', accent: '#662299' }
];

// Course length (how far down the slope to win)
const COURSE_LENGTH = 15000;
const OBSTACLE_COUNT = 60;

// Generate obstacles for a race
function generateObstacles() {
  const obstacles = [];
  const types = ['tree', 'rock', 'snowman', 'mogul'];
  for (let i = 0; i < OBSTACLE_COUNT; i++) {
    obstacles.push({
      x: Math.random() * 360 + 20,
      y: 600 + Math.random() * (COURSE_LENGTH - 800),
      type: types[Math.floor(Math.random() * types.length)],
      width: 30 + Math.random() * 20,
      height: 30 + Math.random() * 20
    });
  }
  // Add some boost pads
  for (let i = 0; i < 15; i++) {
    obstacles.push({
      x: Math.random() * 340 + 30,
      y: 800 + Math.random() * (COURSE_LENGTH - 1000),
      type: 'boost',
      width: 40,
      height: 40
    });
  }
  return obstacles;
}

io.on('connection', (socket) => {
  console.log('Player connected:', socket.id);

  // Create a new room
  socket.on('createRoom', (playerName) => {
    const roomCode = generateRoomCode();
    rooms[roomCode] = {
      code: roomCode,
      players: [],
      state: 'waiting', // waiting, countdown, racing, finished
      obstacles: generateObstacles(),
      startTime: null,
      finishOrder: []
    };

    const player = {
      id: socket.id,
      name: playerName || 'Player 1',
      character: CHARACTERS[0],
      characterIndex: 0,
      x: 200,
      y: 0,
      speed: 0,
      distance: 0,
      finished: false,
      finishTime: null,
      stunned: false
    };

    rooms[roomCode].players.push(player);
    socket.join(roomCode);
    socket.roomCode = roomCode;

    socket.emit('roomCreated', {
      roomCode,
      playerId: socket.id,
      player,
      characters: CHARACTERS
    });

    io.to(roomCode).emit('playerList', rooms[roomCode].players);
  });

  // Join an existing room
  socket.on('joinRoom', ({ roomCode, playerName }) => {
    const code = roomCode.toUpperCase();
    const room = rooms[code];

    if (!room) {
      socket.emit('joinError', 'Room not found! Check the code and try again.');
      return;
    }

    if (room.players.length >= 4) {
      socket.emit('joinError', 'Room is full! Maximum 4 players.');
      return;
    }

    if (room.state !== 'waiting') {
      socket.emit('joinError', 'Race already started!');
      return;
    }

    const charIndex = room.players.length;
    const player = {
      id: socket.id,
      name: playerName || `Player ${charIndex + 1}`,
      character: CHARACTERS[charIndex],
      characterIndex: charIndex,
      x: 200,
      y: 0,
      speed: 0,
      distance: 0,
      finished: false,
      finishTime: null,
      stunned: false
    };

    room.players.push(player);
    socket.join(code);
    socket.roomCode = code;

    socket.emit('roomJoined', {
      roomCode: code,
      playerId: socket.id,
      player,
      characters: CHARACTERS
    });

    io.to(code).emit('playerList', room.players);
  });

  // Change character
  socket.on('changeCharacter', (characterIndex) => {
    const room = rooms[socket.roomCode];
    if (!room || room.state !== 'waiting') return;

    const player = room.players.find(p => p.id === socket.id);
    if (!player) return;

    // Check if character is taken
    const taken = room.players.some(p => p.id !== socket.id && p.characterIndex === characterIndex);
    if (taken) {
      socket.emit('characterTaken', 'That character is already taken!');
      return;
    }

    player.character = CHARACTERS[characterIndex];
    player.characterIndex = characterIndex;
    io.to(socket.roomCode).emit('playerList', room.players);
  });

  // Start the race
  socket.on('startRace', () => {
    const room = rooms[socket.roomCode];
    if (!room || room.state !== 'waiting') return;
    if (room.players.length < 1) return;

    room.state = 'countdown';
    io.to(socket.roomCode).emit('countdown', { obstacles: room.obstacles, courseLength: COURSE_LENGTH });

    // 3-2-1-GO countdown
    setTimeout(() => {
      room.state = 'racing';
      room.startTime = Date.now();
      // Reset all players
      room.players.forEach((p, i) => {
        p.x = 100 + i * 80;
        p.y = 0;
        p.speed = 0;
        p.distance = 0;
        p.finished = false;
        p.finishTime = null;
        p.stunned = false;
      });
      room.finishOrder = [];
      io.to(socket.roomCode).emit('raceStart', { players: room.players });
    }, 4000);
  });

  // Player movement input
  socket.on('playerInput', (input) => {
    const room = rooms[socket.roomCode];
    if (!room || room.state !== 'racing') return;

    const player = room.players.find(p => p.id === socket.id);
    if (!player || player.finished || player.stunned) return;

    // Apply horizontal movement
    const moveSpeed = 5;
    if (input.left) player.x -= moveSpeed;
    if (input.right) player.x += moveSpeed;

    // Keep in bounds
    player.x = Math.max(20, Math.min(380, player.x));

    // Base downhill speed (auto-accelerate)
    const baseSpeed = 4;
    const maxSpeed = input.boost ? 10 : 7;
    player.speed = Math.min(player.speed + 0.1, maxSpeed);
    player.distance += player.speed;

    // Check obstacle collisions
    room.obstacles.forEach(obs => {
      const dx = Math.abs(player.x - obs.x);
      const dy = Math.abs(player.distance - obs.y);
      const hitDist = obs.type === 'boost' ? 25 : 22;

      if (dx < hitDist && dy < hitDist) {
        if (obs.type === 'boost') {
          player.speed = Math.min(player.speed + 3, 12);
          obs.y = -1000; // Remove boost
        } else {
          player.speed = Math.max(1, player.speed - 3);
          player.stunned = true;
          setTimeout(() => {
            if (player) player.stunned = false;
          }, 500);
        }
      }
    });

    // Check finish
    if (player.distance >= COURSE_LENGTH) {
      player.finished = true;
      player.finishTime = Date.now() - room.startTime;
      room.finishOrder.push({
        name: player.name,
        character: player.character,
        time: player.finishTime,
        place: room.finishOrder.length + 1
      });

      io.to(socket.roomCode).emit('playerFinished', {
        player: player.name,
        character: player.character,
        place: room.finishOrder.length,
        time: player.finishTime
      });

      // Check if all players finished
      if (room.finishOrder.length === room.players.length) {
        room.state = 'finished';
        io.to(socket.roomCode).emit('raceFinished', room.finishOrder);
      }
    }
  });

  // Request to play again
  socket.on('playAgain', () => {
    const room = rooms[socket.roomCode];
    if (!room) return;

    room.state = 'waiting';
    room.obstacles = generateObstacles();
    room.finishOrder = [];
    room.players.forEach(p => {
      p.x = 200;
      p.y = 0;
      p.speed = 0;
      p.distance = 0;
      p.finished = false;
      p.finishTime = null;
      p.stunned = false;
    });

    io.to(socket.roomCode).emit('backToLobby', room.players);
  });

  // Disconnect
  socket.on('disconnect', () => {
    console.log('Player disconnected:', socket.id);
    const room = rooms[socket.roomCode];
    if (!room) return;

    room.players = room.players.filter(p => p.id !== socket.id);

    if (room.players.length === 0) {
      delete rooms[socket.roomCode];
    } else {
      io.to(socket.roomCode).emit('playerList', room.players);
      io.to(socket.roomCode).emit('playerDisconnected', socket.id);
    }
  });
});

// Game loop - broadcast positions 30 times per second
setInterval(() => {
  for (const code in rooms) {
    const room = rooms[code];
    if (room.state === 'racing') {
      const positions = room.players.map(p => ({
        id: p.id,
        name: p.name,
        character: p.character,
        x: p.x,
        distance: p.distance,
        speed: p.speed,
        finished: p.finished,
        stunned: p.stunned
      }));
      io.to(code).emit('gameState', { players: positions, courseLength: COURSE_LENGTH });
    }
  }
}, 33);

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log('');
  console.log('==============================================');
  console.log('   DOG MAN SKI RACE is running!');
  console.log('==============================================');
  console.log('');
  console.log(`   Open in your browser: http://localhost:${PORT}`);
  console.log('');
  console.log('   To play on iPads, you need to deploy this');
  console.log('   game online. See the instructions below.');
  console.log('==============================================');
  console.log('');
});
