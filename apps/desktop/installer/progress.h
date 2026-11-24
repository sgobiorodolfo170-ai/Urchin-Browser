#pragma once

// NSIS and archive extraction use different ranges and can restart at zero.
// Keep a high-water mark, and ease toward it without inventing timed progress.
struct InstallProgress {
  int target = 0;
  int shown = 0;
  bool extracting = false;
  void beginExtraction() { extracting = true; if (target < 10) target = 10; }
  void observe(int value, int maximum) {
    if (maximum <= 0 || value < 0) return;
    if (value > maximum) value = maximum;
    int next = extracting ? 10 + (int)((long long)value * 88 / maximum)
                          : (int)((long long)value * 10 / maximum);
    if (next > 98) next = 98;
    if (next > target) target = next;
  }
  void tick() { if (shown < target) ++shown; }
  void complete() { target = shown = 100; }
};
