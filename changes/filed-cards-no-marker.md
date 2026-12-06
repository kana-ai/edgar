### Changed

- Cards EDGAR files no longer end with hidden `<!-- edgar:card -->`, `<!-- edgar:source=… -->` or `<!-- edgar:incident=… -->` markers, which Linear shows as text. EDGAR knows its cards by the record it keeps when it files them. Cards filed by an earlier version keep their markers, and EDGAR still honours them.
- `knownDecisions` of `edgar-self` also takes the key of a ticket EDGAR filed for a fault, such as `ENG-412`, so nobody has to copy a fingerprint out of a hidden marker.
