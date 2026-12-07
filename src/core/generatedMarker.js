'use strict';

const MARKERS = ['Skill Recorder cucumber', 'QA Skill Recorder'];

function hasGeneratedMarker(content) {
  return MARKERS.some((marker) => content.includes(marker));
}

module.exports = { hasGeneratedMarker };
