package jp.kusakari.ec.common.web;

/**
 * Required text typed by a person. @NotBlank and trim() keep full-width spaces (U+3000), so a value of only
 * full-width spaces used to be saved. strip() removes them too; the length limit applies to the stripped value.
 */
public final class TextInput {

  private TextInput() {}

  /** Returns the value without surrounding spaces, or refuses an empty or too long one with 400 INVALID_INPUT. */
  public static String required(String value, int maxLength) {
    String text = value.strip();
    if (text.isEmpty() || text.length() > maxLength) throw new ApiException(
      400,
      ApiErrors.INVALID_INPUT,
      ApiErrors.INVALID_INPUT_MESSAGE
    );
    return text;
  }
}

