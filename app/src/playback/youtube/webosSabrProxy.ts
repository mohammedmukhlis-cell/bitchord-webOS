/** Engine request filters must leave SABR URLs alone so the adapter can still see googlevideo hosts. */
export function shouldProxyEngineRequest(options: { proxyMedia: boolean; webOS: boolean; sabrActive: boolean }): boolean {
  return options.proxyMedia || (options.webOS && !options.sabrActive);
}

export function shouldSeekCombinedAudio(resumeAudio: boolean, sameDeck: boolean, sameVideo: boolean): boolean {
  return resumeAudio && sameDeck && sameVideo;
}
