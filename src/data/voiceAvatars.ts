export const VOICE_AVATAR_BY_ID: Record<string, string> = {
  // 9 Classic Phumi studio avatars
  warm_narrator: "/assets/phumi-studio/avatars/sokha.svg",
  deep_narrator: "/assets/phumi-studio/avatars/dara.svg",
  bright_storyteller: "/assets/phumi-studio/avatars/bopha.svg",
  vichea: "/assets/phumi-studio/avatars/vichea.svg",
  sophea: "/assets/phumi-studio/avatars/sophea.svg",
  rithy: "/assets/phumi-studio/avatars/rithy.svg",
  chantha: "/assets/phumi-studio/avatars/chantha.svg",
  malis: "/assets/phumi-studio/avatars/malis.svg",
  piseth: "/assets/phumi-studio/avatars/piseth.svg",

  // 25 Phumi character avatars (female, male, elderly, kids, fantasy/roles)
  khmer_announcer: "/assets/avatars/phumi_khmer_announcer.svg",
  khmer_child_boy: "/assets/avatars/phumi_khmer_child_boy.svg",
  khmer_child_girl: "/assets/avatars/phumi_khmer_child_girl.svg",
  khmer_comic: "/assets/avatars/phumi_khmer_comic.svg",
  khmer_detective: "/assets/avatars/phumi_khmer_detective.svg",
  khmer_elder_woman: "/assets/avatars/phumi_khmer_elder_woman.svg",
  khmer_father: "/assets/avatars/phumi_khmer_father.svg",
  khmer_giant: "/assets/avatars/phumi_khmer_giant.svg",
  khmer_grandfather: "/assets/avatars/phumi_khmer_grandfather.svg",
  khmer_host: "/assets/avatars/phumi_khmer_host.svg",
  khmer_little_boy: "/assets/avatars/phumi_khmer_little_boy.svg",
  khmer_market_seller: "/assets/avatars/phumi_khmer_market_seller.svg",
  khmer_middle_aged_man: "/assets/avatars/phumi_khmer_middle_aged_man.svg",
  khmer_middle_aged_woman: "/assets/avatars/phumi_khmer_middle_aged_woman.svg",
  khmer_mother: "/assets/avatars/phumi_khmer_mother.svg",
  khmer_newsreader: "/assets/avatars/phumi_khmer_newsreader.svg",
  khmer_robot: "/assets/avatars/phumi_khmer_robot.svg",
  khmer_sports_commentator: "/assets/avatars/phumi_khmer_sports_commentator.svg",
  khmer_teacher: "/assets/avatars/phumi_khmer_teacher.svg",
  khmer_teen_boy: "/assets/avatars/phumi_khmer_teen_boy.svg",
  khmer_teen_girl: "/assets/avatars/phumi_khmer_teen_girl.svg",
  khmer_toddler_girl: "/assets/avatars/phumi_khmer_toddler_girl.svg",
  khmer_witch: "/assets/avatars/phumi_khmer_witch.svg",
  khmer_young_man: "/assets/avatars/phumi_khmer_young_man.svg",
  khmer_young_woman: "/assets/avatars/phumi_khmer_young_woman.svg",

  // 23 Apsara voice avatars
  "91": "/assets/avatars/91.svg",
  "93": "/assets/avatars/93.svg",
  "94": "/assets/avatars/94.svg",
  "36": "/assets/avatars/36.svg",
  "40": "/assets/avatars/40.svg",
  "95": "/assets/avatars/95.svg",
  "16985": "/assets/avatars/16985.svg",
  "18355": "/assets/avatars/18355.svg",
  "18353": "/assets/avatars/18353.svg",
  "18354": "/assets/avatars/18354.svg",
  "16987": "/assets/avatars/16987.svg",
  "90": "/assets/avatars/90.svg",
  "12966": "/assets/avatars/12966.svg",
  "18356": "/assets/avatars/18356.svg",
  "89": "/assets/avatars/89.svg",
  "88": "/assets/avatars/88.svg",
  "87": "/assets/avatars/87.svg",
  "16989": "/assets/avatars/16989.svg",
  "86": "/assets/avatars/86.svg",
  "16991": "/assets/avatars/16991.svg",
  "16993": "/assets/avatars/16993.svg",
  "16994": "/assets/avatars/16994.svg",
  "85": "/assets/avatars/85.svg",
};

export function getVoiceAvatarUrl(voiceId: string): string | undefined {
  if (VOICE_AVATAR_BY_ID[voiceId]) {
    return VOICE_AVATAR_BY_ID[voiceId];
  }
  if (voiceId.startsWith("phumi_")) {
    return VOICE_AVATAR_BY_ID[voiceId.slice(6)];
  }
  return VOICE_AVATAR_BY_ID[`phumi_${voiceId}`];
}
