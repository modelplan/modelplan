// SPDX-License-Identifier: MIT

public extension RowsRowsSummary {
    /// The summary in the requested locale, from the text catalogue. Nil for a summary whose sentence is not in it,
    /// also one from a newer engine: the caller then shows `text`, which every engine delivers.
    func sentence(locale: String) -> String? {
        reason.code == .readersOff ? WireCatalogue.sentence("summary.readersOff", locale: locale)! : nil
    }
}
