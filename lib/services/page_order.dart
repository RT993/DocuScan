/// Duplex without a duplex scanner: scan all fronts, flip the stack, scan all
/// backs. When the stack is flipped as a whole the backs arrive in reverse.
List<T> interleaveDuplex<T>(List<T> fronts, List<T> backs,
    {bool backsReversed = true}) {
  if (fronts.length != backs.length) {
    throw ArgumentError(
        'Front/back counts differ (${fronts.length} vs ${backs.length}); a page is missing.');
  }
  final b = backsReversed ? backs.reversed.toList() : backs;
  return [for (var i = 0; i < fronts.length; i++) ...[fronts[i], b[i]]];
}
