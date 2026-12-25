import type { YoutubeSearchResult, YoutubeVideoStats } from "../providers/youtube.js";

export function searchFixture(query: string): YoutubeSearchResult[] {
  return [
    {
      videoId: "FIXTURE_VIDEO_1",
      title: `[FIXTURE] نتيجة بحث تجريبية عن: ${query}`,
      channelTitle: "FIXTURE Channel A",
      channelId: "FIXTURE_CHANNEL_A",
      publishedAt: "2022-01-01T00:00:00Z",
    },
    {
      videoId: "FIXTURE_VIDEO_2",
      title: `[FIXTURE] نتيجة بحث تجريبية ثانية عن: ${query}`,
      channelTitle: "FIXTURE Channel B",
      channelId: "FIXTURE_CHANNEL_B",
      publishedAt: "2023-06-15T00:00:00Z",
    },
  ];
}

export function statsFixture(videoIds: string[]): YoutubeVideoStats[] {
  return videoIds.map((id, idx) => ({
    videoId: id,
    viewCount: 100000 + idx * 5000, // FIXTURE value — never a real observed count
    likeCount: 2000 + idx * 100,
    publishedAt: "2022-01-01T00:00:00Z",
    channelId: "FIXTURE_CHANNEL",
    title: `[FIXTURE] ${id}`,
  }));
}
