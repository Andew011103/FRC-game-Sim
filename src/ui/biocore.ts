// A prank: a made-up 2027 game, BIOCORE, on the Change game screen. It cannot be played;
// choosing it only plays its "game reveal" as an opening text crawl, then returns to the menu.
// Satire, written by the developer. Not a real game.

import type { PieceCard } from '../games/types';

export const BIOCORE_CARD = {
  id: 'biocore-2027',
  label: 'BIOCORE',
  year: '2027',
  pieces: [{ name: 'Seed Pod', shape: 'football', color: '#f5bb29' }] as PieceCard[],
};

const SEEN_KEY = 'drive-practice.biocore-seen';

/** Whether this player has watched the reveal: until then, the Change game button is marked New. */
export function revealSeen(): boolean {
  try {
    return localStorage.getItem(SEEN_KEY) === '1';
  } catch {
    return false;
  }
}

export function markRevealSeen(): void {
  try {
    localStorage.setItem(SEEN_KEY, '1');
  } catch {
    // Without storage, the button just stays marked.
  }
}

/** The line shown first, alone, before the title. */
export const CRAWL_OPENER = 'In a season not so long from now, on a field far, far away….';

/** Above the title, as an episode number. */
export const CRAWL_EPISODE = 'Season 2027';

/** The crawl's chapters: a heading and the narration under it, read from the reveal video. */
export const CRAWL_CHAPTERS: { title: string; text: string }[] = [
  {
    title: 'Match Overview',
    text:
      'Welcome to the 2027 FIRST® Robotics Competition game BIOCORE™, presented by Haas. ' +
      'Two Alliances of three teams each compete to earn points by planting Seed Pods onto the Tree Bed, traversing the rainforest, and climbing the Central Tree. ' +
      'Alliances earn additional rewards for cooperating with the other alliance and meeting scoring thresholds. ' +
      'Robots start each Match touching the Central Tree and may be preloaded with one Seed Pod.',
  },
  {
    title: 'Autonomous Period',
    text:
      'During the first 20 seconds of the Match, Robots are Autonomous and can be programmed to plant Pods in all layers of the Tree Beds and climb the Central Tree to the Understory Layer. ' +
      'Robots may not cross their section of the Alliance Zone during the Autonomous phase. ' +
      'Human Players on the Central Tree can also load Pods from the Seed Bank for robots to score. Each Seed Pod scored during Auto are worth double their usual points. ' +
      'Robots can drive across the Alliance Zone to collect additional Pods from the Central Tree, and climb the Tree Beds to score Pods in higher levels. ' +
      'The remaining two minutes and 15 seconds of the Match are the Teleop period where Drivers control their Robots.',
  },
  {
    title: 'Teleoperated Shifts',
    text:
      'Robots can collect Seed Pods from human players at the Central Tree to plant on their Tree Beds. ' +
      'Pods planted on higher levels of the Tree Beds are worth more points. ' +
      'If an alliance can score enough Pods on all three levels, they will earn an additional ranking point. ' +
      'Robots can also deliver Seed Pods to the Seed Bank. ' +
      'Once recieved, each Pod can be used to exchange for different weather conditions. Weather Conditions take effect to the Alliances immediately to gain a temporary advantage during the Match. ' +
      'The Sunny Weather Condition increases scoring for 10 seconds for the upper two Tree Beds. ' +
      'The Rainy Weather Condition lowers the Level 2, Level 3, or all the Tree Beds to the lowest level, while scoring is unaffected. ' +
      'The Thunderstorm Weather Condition invalidates the climb of one, two, or three opposing Robots on the Canopy Layer during the Endgame. ' +
      'At the end of the match, if neither Alliance has used their Thunderstorm Weather Condition, all teams earn a Co-op Ranking Point.',
  },
  {
    title: 'End Game and Scoring',
    text:
      'Teams that can score enough Pods on all three levels will earn a Conservation Ranking Point. ' +
      'As time runs out, teams return to climb the Central Tree. A Robot that can climb the Understory Level will earn 15 points. ' +
      'A Robot that can climb to the Subcanopy Layer will earn 25 points, and a Robot that can climb to the Canopy Layer will earn 40 points. ' +
      'A Robot that helps an Alliance partner climb will earn an additional 30 points. ' +
      'If all three members successfully climb, the alliance can save the trees and gain an additional ranking point. ' +
      'The Alliance that earns the most points overall wins the Match.',
  },
];
