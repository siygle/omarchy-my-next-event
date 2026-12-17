.pragma library

// Quickshell allows one IpcHandler per target. With several monitors the bar
// widget (and so its IpcHandler) exists once per screen; only the first live
// instance keeps its handler enabled, and hands it over when destroyed.
var owners = []
var listeners = []

function notify() {
  listeners = listeners.filter(function(l) {
    try { l(); return true } catch (e) { return false }
  })
}

function watch(fn) { listeners.push(fn) }

function claim(o) {
  if (owners.indexOf(o) < 0) { owners.push(o); notify() }
}

function release(o) {
  var i = owners.indexOf(o)
  if (i >= 0) { owners.splice(i, 1); notify() }
}

function isOwner(o) { return owners.length > 0 && owners[0] === o }
