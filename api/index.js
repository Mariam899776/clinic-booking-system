'use strict';
// The host runs the app as a function: every request comes in here and the same Express app
// answers it, so one codebase serves a laptop and the deployment.
module.exports = require('../server');
