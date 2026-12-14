require('dotenv').config();

// server_part1 creates the shared Express app and database connection.
require('./server_part1');

// server_part2 provides the isolated per-user message handler.
require('./server_part2');

// server_part3 provides WhatsApp session creation and reconnect logic.
require('./server_part3');

// server_part4 registers API routes and starts the shared HTTP server.
require('./server_part4');
